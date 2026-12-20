import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest'

// The config reader resolves the home directory from process.env.HOME at
// call time, so HOME must point at a temp dir before index.js is imported.
// This keeps the tests from reading or deleting anything in the real home
// directory.
const home = mkdtempSync(join(tmpdir(), 'config-test-home-'))
process.env.HOME = home

describe('config', () => {
  let cwd
  let originalCwd
  let config

  beforeEach(async () => {
    originalCwd = process.cwd()
    cwd = mkdtempSync(join(tmpdir(), 'config-test-'))
    process.chdir(cwd)
    config = (await import('../index.js')).default
  })

  afterEach(() => {
    process.chdir(originalCwd)
    rmSync(cwd, { recursive: true, force: true })
    // Reset the temp home between tests so home-discovered files written by
    // one test don't leak into the next.
    rmSync(join(home, '.myapprc'), { force: true })
    rmSync(join(home, '.config'), { recursive: true, force: true })
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  afterAll(() => {
    rmSync(home, { recursive: true, force: true })
  })

  test('should be a function', () => {
    expect(typeof config).toBe('function')
  })

  test('should return an object when called', () => {
    const result = config('test')
    expect(typeof result).toBe('object')
  })

  test('should handle missing config files gracefully', () => {
    const result = config('nonexistent')
    expect(typeof result).toBe('object')
  })

  test('should throw for an invalid app name', () => {
    expect(() => config('')).toThrow(TypeError)
    expect(() => config(undefined)).toThrow(TypeError)
  })

  test('should load values from .config/{appName}.json', () => {
    mkdirSync(join(cwd, '.config'))
    writeFileSync(
      join(cwd, '.config', 'myapp.json'),
      JSON.stringify({ port: 3000, host: 'localhost' }),
    )

    const result = config('myapp')
    expect(result.port).toBe(3000)
    expect(result.host).toBe('localhost')
  })

  test('should warn and fall back to empty config for invalid JSON', () => {
    mkdirSync(join(cwd, '.config'))
    writeFileSync(join(cwd, '.config', 'broken.json'), '{not valid json')

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = config('broken')

    expect(warn).toHaveBeenCalled()
    // The cwd .config file is only parsed as JSON (no INI fallback),
    // so the raw content must not surface as a parsed key
    expect(result).not.toHaveProperty('not valid json')
  })

  test('should merge prefixed environment variables over file config', () => {
    mkdirSync(join(cwd, '.config'))
    writeFileSync(
      join(cwd, '.config', 'myapp.json'),
      JSON.stringify({ port: 3000 }),
    )

    vi.stubEnv('MYAPP_PORT', '8080')

    const result = config('myapp')
    expect(result.port).toBe('8080')
  })

  test('should not leak unrelated environment variables', () => {
    vi.stubEnv('SOME_UNRELATED_VAR', 'x')

    const result = config('test')
    expect(result).not.toHaveProperty('PATH')
    expect(result).not.toHaveProperty('HOME')
    expect(result).not.toHaveProperty('SOME_UNRELATED_VAR')
  })

  test('should nest env vars separated by __', () => {
    vi.stubEnv('MYAPP_DEBUG__ENABLED', 'true')

    const result = config('myapp')
    expect(result.debug).toEqual({ enabled: 'true' })
  })

  test('should match env var prefixes case-insensitively', () => {
    vi.stubEnv('myapp_port', '9090')

    const result = config('myapp')
    expect(result.port).toBe('9090')
  })

  test('should ignore env vars that are only the bare prefix', () => {
    vi.stubEnv('MYAPP_', 'stray')

    const result = config('myapp')
    expect(result).not.toHaveProperty('stray')
    expect(Object.keys(result)).not.toContain('')
  })

  test('should let command line arguments override env vars', () => {
    vi.stubEnv('MYAPP_PORT', '8080')

    const result = config('myapp', ['--port', '7070'])
    expect(result.port).toBe(7070)
  })

  test('should preserve nested config file values not overridden by env', () => {
    mkdirSync(join(cwd, '.config'))
    writeFileSync(
      join(cwd, '.config', 'myapp.json'),
      JSON.stringify({ server: { host: 'localhost', port: 3000 } }),
    )

    vi.stubEnv('MYAPP_SERVER__PORT', '8080')

    const result = config('myapp')
    expect(result.server).toEqual({ host: 'localhost', port: '8080' })
  })

  test('should handle JSON config files containing comments', () => {
    mkdirSync(join(cwd, '.config'))
    writeFileSync(
      join(cwd, '.config', 'myapp.json'),
      '{\n  // a comment\n  "port": 3000\n}',
    )

    const result = config('myapp')
    expect(result.port).toBe(3000)
  })

  test('should handle a config file that contains a JSON array', () => {
    mkdirSync(join(cwd, '.config'))
    writeFileSync(join(cwd, '.config', 'myapp.json'), '[1, 2, 3]')

    const result = config('myapp')
    expect(result).not.toHaveProperty('port')
  })

  test('should load config from ~/.{appName}rc', () => {
    writeFileSync(join(home, '.myapprc'), 'port=4000\nhost=remotehost')

    const result = config('myapp', [])
    expect(result.port).toBe('4000')
    expect(result.host).toBe('remotehost')
  })

  test('should load config from ~/.config/{appName}', () => {
    mkdirSync(join(home, '.config'), { recursive: true })
    writeFileSync(join(home, '.config', 'myapp'), 'port=5000')

    const result = config('myapp', [])
    expect(result.port).toBe('5000')
  })

  test('should let cwd .config file override rc-discovered config', () => {
    writeFileSync(join(home, '.myapprc'), 'port=4000')
    mkdirSync(join(cwd, '.config'))
    writeFileSync(
      join(cwd, '.config', 'myapp.json'),
      JSON.stringify({ port: 3000 }),
    )

    const result = config('myapp', [])
    expect(result.port).toBe(3000)
  })

  test('should warn and ignore invalid JSON in an rc-discovered config file', () => {
    writeFileSync(join(home, '.myapprc'), '{not valid json')

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = config('myapp', [])

    expect(warn).toHaveBeenCalled()
    expect(result).not.toHaveProperty('not valid json')
  })

  test('should ignore __proto__ keys in env vars', () => {
    vi.stubEnv('MYAPP___PROTO___X', 'polluted')

    const result = config('myapp', [])
    expect(result).not.toHaveProperty('__proto__')
    expect({}.x).toBeUndefined()
  })

  test('should ignore __proto__ keys in command line arguments', () => {
    const result = config('myapp', ['--__proto__.x', 'polluted'])
    expect(result).not.toHaveProperty('__proto__')
    expect({}.x).toBeUndefined()
  })

  test('should default argv to process.argv.slice(2)', () => {
    const originalArgv = process.argv
    process.argv = ['node', 'app.js', '--port', '6060']
    try {
      const result = config('myapp')
      expect(result.port).toBe(6060)
    } finally {
      process.argv = originalArgv
    }
  })

  test('should treat null argv as if it were not provided', () => {
    const originalArgv = process.argv
    process.argv = ['node', 'app.js', '--port', '6060']
    try {
      const result = config('myapp', null)
      expect(result.port).toBe(6060)
    } finally {
      process.argv = originalArgv
    }
  })

  test('should throw for an appName containing a null byte', () => {
    expect(() => config('my\0app')).toThrow(TypeError)
  })

  test('should strip nested __proto__ keys assigned directly by deepMerge', () => {
    mkdirSync(join(cwd, '.config'))
    writeFileSync(
      join(cwd, '.config', 'myapp.json'),
      '{"a": {"__proto__": {"isAdmin": true}}}',
    )

    const result = config('myapp', [])
    expect(result.a).not.toHaveProperty('__proto__')
    expect({}.isAdmin).toBeUndefined()
    // Object.assign must not change the target's prototype
    const target = {}
    Object.assign(target, result.a)
    expect(Object.getPrototypeOf(target)).toBe(Object.prototype)
  })

  test('should expand dotted keys in INI config files', () => {
    writeFileSync(join(home, '.myapprc'), 'server.port=8080')

    const result = config('myapp', [])
    expect(result.server).toEqual({ port: '8080' })
    expect(Object.keys(result)).not.toContain('server.port')
  })

  test('should expand dotted keys in JSON config files', () => {
    mkdirSync(join(cwd, '.config'))
    writeFileSync(join(cwd, '.config', 'myapp.json'), '{"server.port": 8080}')

    const result = config('myapp', [])
    expect(result.server).toEqual({ port: 8080 })
    expect(Object.keys(result)).not.toContain('server.port')
  })

  test('should merge dotted file keys with dotted argv keys', () => {
    writeFileSync(join(home, '.myapprc'), 'server.port=8080')

    const result = config('myapp', ['--server.port', '9090'])
    expect(result.server).toEqual({ port: 9090 })
  })

  test('should expand dotted segments in env vars', () => {
    vi.stubEnv('MYAPP_SERVER__PORT.HOST', 'example.com')

    const result = config('myapp', [])
    expect(result.server).toEqual({ port: { host: 'example.com' } })
  })

  test('should apply longer env var keys last regardless of order', () => {
    // MYAPP_A=2 and MYAPP_A__B=1: the nested key must win because it is
    // more specific, regardless of process.env iteration order.
    vi.stubEnv('MYAPP_A', '2')
    vi.stubEnv('MYAPP_A__B', '1')

    const result = config('myapp', [])
    expect(result.a).toEqual({ b: '1' })
  })

  test('should warn with a distinct message for valid JSON that is not an object', () => {
    mkdirSync(join(cwd, '.config'))
    writeFileSync(join(cwd, '.config', 'myapp.json'), '[1, 2, 3]')

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = config('myapp', [])

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('expected a JSON object'),
    )
    expect(result).toEqual({})
  })

  test('should throw for an appName containing a path separator', () => {
    expect(() => config('my/app')).toThrow(TypeError)
    expect(() => config('my\\app')).toThrow(TypeError)
  })

  test('should load JSON content from an rc-discovered config file', () => {
    writeFileSync(join(home, '.myapprc'), '{\n  "port": 4000\n}')

    const result = config('myapp', [])
    expect(result.port).toBe(4000)
  })

  test('should warn for invalid JSON in an rc-discovered file starting with {', () => {
    // Content starting with `{` is routed to the JSON parser; invalid
    // JSON there must warn and be ignored rather than fall back to INI.
    writeFileSync(join(home, '.myapprc'), '{ "port": }')

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = config('myapp', [])

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Ignoring invalid JSON'),
    )
    expect(result).toEqual({})
  })

  test('should load config from ~/.config/{appName}/config', () => {
    mkdirSync(join(home, '.config', 'myapp'), { recursive: true })
    writeFileSync(join(home, '.config', 'myapp', 'config'), 'port=5000')

    const result = config('myapp', [])
    expect(result.port).toBe('5000')
  })

  test('should load config from ~/.{appName}/config', () => {
    mkdirSync(join(home, '.myapp'), { recursive: true })
    writeFileSync(join(home, '.myapp', 'config'), 'port=6000')

    const result = config('myapp', [])
    expect(result.port).toBe('6000')
  })

  test('should let ~/.{appName}rc override ~/.config/{appName}', () => {
    mkdirSync(join(home, '.config'), { recursive: true })
    writeFileSync(join(home, '.config', 'myapp'), 'port=5000')
    writeFileSync(join(home, '.myapprc'), 'port=4000')

    const result = config('myapp', [])
    expect(result.port).toBe('4000')
  })

  test('should find .{appName}rc by walking up from cwd', () => {
    writeFileSync(join(cwd, '.myapprc'), 'port=7000')
    const nested = join(cwd, 'a', 'b')
    mkdirSync(nested, { recursive: true })
    process.chdir(nested)

    const result = config('myapp', [])
    expect(result.port).toBe('7000')
  })

  test('should strip the minimist _ positional-args key', () => {
    const result = config('myapp', ['positional', '--port', '8080'])
    expect(result).not.toHaveProperty('_')
    expect(result.port).toBe(8080)
  })

  test('should ignore env vars whose keypath contains an unsafe segment', () => {
    vi.stubEnv('MYAPP_A__CONSTRUCTOR__B', 'polluted')

    const result = config('myapp', [])
    expect(result).not.toHaveProperty('constructor')
    expect({}.polluted).toBeUndefined()
  })

  test('should ignore dotted keys with unsafe segments in config files', () => {
    mkdirSync(join(cwd, '.config'))
    writeFileSync(
      join(cwd, '.config', 'myapp.json'),
      '{"a.__proto__.b": 1, "ok": 2}',
    )

    const result = config('myapp', [])
    expect(result).not.toHaveProperty('constructor')
    expect({}.b).toBeUndefined()
    expect(result.ok).toBe(2)
  })

  test('should let argv override values from the cwd .config file', () => {
    mkdirSync(join(cwd, '.config'))
    writeFileSync(
      join(cwd, '.config', 'myapp.json'),
      JSON.stringify({ port: 3000 }),
    )

    const result = config('myapp', ['--port', '9999'])
    expect(result.port).toBe(9999)
  })

  test('should let env vars override rc-discovered config', () => {
    writeFileSync(join(home, '.myapprc'), 'port=4000')
    vi.stubEnv('MYAPP_PORT', '8080')

    const result = config('myapp', [])
    expect(result.port).toBe('8080')
  })

  test('should not mutate the source config file object when merging', () => {
    mkdirSync(join(cwd, '.config'))
    writeFileSync(
      join(cwd, '.config', 'myapp.json'),
      JSON.stringify({ server: { host: 'localhost' } }),
    )

    const result = config('myapp', ['--server.port', '9090'])
    expect(result.server).toEqual({ host: 'localhost', port: 9090 })
    // A second call must see the original file content untouched
    const second = config('myapp', [])
    expect(second.server).toEqual({ host: 'localhost' })
  })
})
