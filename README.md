# @nodebug/config

A simple configuration reader for Node.js (`>=26`). Merges config files, environment variables, and command line arguments into one object. Ships TypeScript definitions.

## Installation

```bash
pnpm add @nodebug/config
```

## Usage

```js
import config from '@nodebug/config'

const appConfig = config('myapp') // loads .config/myapp.json
```

`config(appName, argv?)` — `appName` must be a non-empty string without path separators or null bytes (a `TypeError` is thrown otherwise). `argv` defaults to `process.argv.slice(2)`.

Sources are merged in increasing order of precedence (later overrides earlier):

1. Config files discovered in standard locations (see below)
2. `.config/{appName}.json` in the current working directory
3. Environment variables prefixed with `{APPNAME}_`
4. Command line arguments

Merging is deep: plain objects merge key-by-key; any other value replaces. Keys that could enable prototype pollution (`__proto__`, `constructor`, `prototype`) are ignored in all sources. The minimist positional-args key (`_`) is stripped from CLI arguments.

### Configuration File

Place JSON at `.config/myapp.json`:

```json
{
  // comments are supported
  "port": 3000,
  "host": "localhost"
}
```

Invalid JSON is skipped with a warning. Discovered config files are parsed as either JSON (content starting with `{`) or INI (`port=4000`, one key-value pair per line). Dotted keys (`server.port=8080`) expand into nested objects in all sources. Not supported: YAML or bare `port:4000` lines.

### Environment Variables

Variables prefixed with the app name (case-insensitive) override file values; `__` nests keys:

```bash
export MYAPP_PORT=8080           # overrides "port"
export MYAPP_SERVER__PORT=8080   # sets server.port
```

Only variables with the app's prefix are merged; a variable that is exactly the bare prefix (e.g. `MYAPP_`) is ignored.

### Command Line Arguments

```bash
node app.js --port 8080 --debug true
```

Or pass them explicitly: `config('myapp', ['--port', '8080'])`.

### Config File Discovery

Files are discovered from standard locations in increasing precedence (later overrides earlier):

- `/etc/{appName}/config`, `/etc/{appName}rc` (skipped on Windows)
- `~/.config/{appName}/config`, `~/.config/{appName}`, `~/.{appName}/config`, `~/.{appName}rc`
- `.{appName}rc` found by walking up from the current working directory

Project-local config overrides system and home defaults.

### Multiple Environments

```js
const env = process.env.NODE_ENV || 'development'
const appConfig = config(`myapp-${env}`) // loads .config/myapp-development.json
```

Prefer underscores in app names if you rely on env var overrides (`-` is not portable).

### TypeScript

```ts
const appConfig = config<AppConfig>('myapp')
```

### Caching

Config is read from disk on every call; cache the result yourself if needed:

```js
const cache = new Map()
const getCachedConfig = (name) =>
  cache.get(name) ?? cache.set(name, config(name)).get(name)
```

## Contributing

Fork, branch, change, test, and submit a pull request.

```bash
pnpm install && pnpm test && pnpm lint && pnpm format
```

## Security

Supported: 2.1.x. Report vulnerabilities to nodebug@outlook.com; we respond within 48 hours.

## License

MPL-2.0
