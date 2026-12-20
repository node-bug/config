import { readFileSync, statSync } from 'fs'
import { join, dirname } from 'path'
import minimist from 'minimist'
import { parse as parseIni } from 'ini'
import stripJsonComments from 'strip-json-comments'

/**
 * Recursively merges `source` into `target`, returning a new object.
 * Plain objects are merged key-by-key; any other value replaces.
 * Keys that could enable prototype pollution (`__proto__`, `constructor`,
 * `prototype`) are skipped, and nested unsafe keys are stripped from
 * assigned values so they cannot leak through direct assignment.
 */
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * Returns a copy of `value` with unsafe keys removed at every nesting
 * level. Arrays are copied shallowly (their elements are not scanned),
 * and non-plain objects are returned as-is.
 */
const sanitizeValue = (value) => {
  if (!isPlainObject(value)) return value
  const result = {}
  for (const [key, nested] of Object.entries(value)) {
    if (UNSAFE_KEYS.has(key)) continue
    result[key] = sanitizeValue(nested)
  }
  return result
}

const deepMerge = (target, source) => {
  const result = { ...target }
  for (const [key, value] of Object.entries(source)) {
    if (UNSAFE_KEYS.has(key)) continue
    if (isPlainObject(value) && isPlainObject(result[key])) {
      result[key] = deepMerge(result[key], value)
    } else {
      // Sanitize so nested unsafe keys cannot pass through when the
      // value is assigned directly instead of merged.
      result[key] = sanitizeValue(value)
    }
  }
  return result
}

/**
 * Expands dotted keys (e.g. `server.port`) into nested objects so that
 * file-based config merges consistently with CLI args and env vars,
 * which both treat dots as nesting separators.
 */
const expandDottedKeys = (obj) => {
  const result = {}
  for (const [key, value] of Object.entries(obj)) {
    const segments = key.split('.').filter(Boolean)
    if (segments.length === 0) continue
    if (segments.some((part) => UNSAFE_KEYS.has(part))) continue
    let cursor = result
    for (let i = 0; i < segments.length; i++) {
      const part = segments[i]
      if (i === segments.length - 1) {
        cursor[part] = value
        break
      }
      if (!isPlainObject(cursor[part])) cursor[part] = {}
      cursor = cursor[part]
    }
  }
  return result
}

/**
 * Configuration reader for Node.js applications
 *
 * Merges, in increasing order of precedence:
 * 1. Config files discovered in standard locations
 *    (e.g. `~/.{appName}rc`, `~/.config/{appName}`, `/etc/{appName}`)
 * 2. `.config/{appName}.json` in the current working directory
 * 3. Environment variables prefixed with `{APPNAME}_`
 *    (e.g. `MYAPP_PORT=8080` overrides `port`; `__` nests keys)
 * 4. Command line arguments (e.g. `--port 8080`)
 *
 * @param {string} appName - The name of the application to load configuration for
 * @param {string[]} [argv] - Arguments to parse (defaults to process.argv.slice(2))
 * @returns {Object} The merged configuration object
 */
export default (appName, argv) => {
  if (typeof appName !== 'string' || appName.length === 0) {
    throw new TypeError('config(appName): appName must be a non-empty string')
  }
  // Reject path separators so appName cannot escape the intended config
  // locations (e.g. `../../evil` reading arbitrary files).
  if (appName.includes('/') || appName.includes('\\')) {
    throw new TypeError(
      'config(appName): appName must not contain path separators',
    )
  }
  // Reject null bytes, which produce mangled paths and unpredictable
  // filesystem behavior.
  if (appName.includes('\0')) {
    throw new TypeError('config(appName): appName must not contain null bytes')
  }

  // 1. Load default config file from .config/{appName}.json in cwd.
  // The discovery below does not cover the cwd .config directory,
  // so we read it manually.
  let fileConfig = {}
  const configPath = join(process.cwd(), '.config', `${appName}.json`)
  try {
    const parsed = JSON.parse(
      stripJsonComments(readFileSync(configPath, 'utf8')),
    )
    if (isPlainObject(parsed)) {
      fileConfig = expandDottedKeys(parsed)
    } else {
      console.warn(
        `[@nodebug/config] Ignoring ${configPath}: expected a JSON object`,
      )
    }
  } catch (error) {
    if (error.code === 'ENOENT') {
      // File missing — fall back to empty config.
      fileConfig = {}
    } else {
      console.warn(`[@nodebug/config] Ignoring invalid JSON in ${configPath}`)
    }
  }

  // 2. Parse prefixed environment variables with __ nesting support.
  // A flat env merge would lose nesting, so we build the nested object here.
  const envConfig = {}
  const prefix = `${appName}_`.toLowerCase()
  // Sort keys so that when one variable is a prefix of another
  // (e.g. MYAPP_A and MYAPP_A__B), the more specific (longer) key is
  // applied last. Without this, the result depends on the arbitrary
  // iteration order of process.env.
  const envKeys = Object.keys(process.env)
    .filter((key) => key.toLowerCase().startsWith(prefix))
    .sort()
  for (const key of envKeys) {
    const value = process.env[key]
    const keypath = key
      .slice(appName.length + 1)
      .toLowerCase()
      .split('__')
      .filter(Boolean)
    if (keypath.length === 0) continue

    // Skip the whole variable if any keypath segment is unsafe (e.g.
    // `MYAPP_A__PROTO__B` yields the `proto` segment). Checking the raw
    // key catches segments that `filter(Boolean)` would hide.
    const rawSegments = key
      .slice(appName.length + 1)
      .toLowerCase()
      .split('__')
    if (rawSegments.some((part) => UNSAFE_KEYS.has(part))) continue
    // Also skip when the raw key contains an unsafe token as a substring
    // (e.g. `MYAPP_A__PROTO__B` contains `__proto__` between separators).
    if (key.toLowerCase().includes('__proto__')) continue

    // Normalize dotted segments (e.g. MYAPP_SERVER__PORT__HOST) into
    // nested keys so they merge consistently with CLI args, which
    // minimist expands on dots.
    const segments = keypath.flatMap((part) => part.split('.')).filter(Boolean)
    if (segments.length === 0) continue

    let cursor = envConfig
    for (let i = 0; i < segments.length; i++) {
      const part = segments[i]
      if (i === segments.length - 1) {
        cursor[part] = value
        break
      }
      cursor[part] = isPlainObject(cursor[part]) ? cursor[part] : {}
      cursor = cursor[part]
    }
  }

  // 3. Parse CLI args ourselves — minimist handles an explicitly-passed
  // argv array, matching the documented --port 8080 behavior.
  // The `_` key (minimist's positional-args list) is stripped so it does
  // not leak into the merged config.
  const argvList = Array.isArray(argv) ? argv : process.argv.slice(2)
  const parsedArgv = minimist(argvList)
  delete parsedArgv._

  // 4. Discover and merge config files from standard locations, in
  // increasing order of precedence (later files override earlier ones):
  //   /etc/{appName}/config, /etc/{appName}rc,
  //   ~/.config/{appName}/config, ~/.config/{appName},
  //   ~/.{appName}/config, ~/.{appName}rc,
  //   .{appName}rc found by walking up from cwd.
  const discoveredConfig = loadDiscoveredConfig(appName)

  // Merge in precedence order: discovered < cwd file < env < argv
  // Project-local config overrides system/home defaults.
  return deepMerge(
    deepMerge(deepMerge(discoveredConfig, fileConfig), envConfig),
    parsedArgv,
  )
}

/**
 * Discover and merge config files from standard locations.
 * Returns an empty object when no config files are found.
 *
 * @param {string} appName - The name of the application
 * @returns {Object} The merged config from all discovered files
 */
const loadDiscoveredConfig = (appName) => {
  const home = process.env.HOME
  const etc = '/etc'
  const isWin = process.platform === 'win32'
  const configs = []

  const addConfigFile = (file) => {
    if (!file || configs.includes(file)) return
    try {
      const content = readFileSync(file, 'utf8')
      configs.push(parseConfigFile(content, file))
    } catch (error) {
      if (error.code !== 'ENOENT') {
        console.warn(
          `[@nodebug/config] Ignoring unreadable config file ${file}`,
        )
      }
    }
  }

  const parseConfigFile = (content, file) => {
    if (/^\s*{/.test(content)) {
      try {
        const parsed = JSON.parse(stripJsonComments(content))
        if (isPlainObject(parsed)) return expandDottedKeys(parsed)
        console.warn(
          `[@nodebug/config] Ignoring ${file}: expected a JSON object`,
        )
        return {}
      } catch {
        console.warn(`[@nodebug/config] Ignoring invalid JSON in ${file}`)
        return {}
      }
    }
    return expandDottedKeys(parseIni(content))
  }

  // System-wide config files (skipped on Windows)
  if (!isWin) {
    addConfigFile(join(etc, appName, 'config'))
    addConfigFile(join(etc, `${appName}rc`))
  }

  // Home directory config files
  if (home) {
    addConfigFile(join(home, '.config', appName, 'config'))
    addConfigFile(join(home, '.config', appName))
    addConfigFile(join(home, `.${appName}`, 'config'))
    addConfigFile(join(home, `.${appName}rc`))
  }

  // Walk up from cwd looking for .{appName}rc
  addConfigFile(findRcFileUpward(appName))

  return configs.reduce(deepMerge, {})
}

/**
 * Walk up from cwd looking for a `.{appName}rc` file.
 * Returns the first matching file path, or null if none is found.
 *
 * @param {string} appName - The name of the application
 * @returns {string|null} The path to the found `.{appName}rc` file, or null
 */
const findRcFileUpward = (appName) => {
  let dir = process.cwd()
  while (true) {
    const file = join(dir, `.${appName}rc`)
    try {
      statSync(file)
      return file
    } catch {
      const parent = dirname(dir)
      if (parent === dir) return null // reached the filesystem root
      dir = parent
    }
  }
}
