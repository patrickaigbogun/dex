# Structured Logging (`@dex/core` & `@dex/server`)

Dex includes built-in structured logging with persistent log rotation and Elysia request correlation.

## Logger API

```ts
import { logger, createLogger } from '@dex/core'

logger.info('Server started', { port: 7990 })
const authLog = logger.child({ module: 'auth' })
authLog.warn('Rate limit reached', { ip: '127.0.0.1' })

const custom = createLogger({ level: 'debug', format: 'json', file: true })
```

Levels: `debug` | `info` | `warn` | `error` (overridable via `DEX_LOG_LEVEL`).

## Persistent `logs/dex.log` & Rotation

Configure `server.logging` in `config/core/server.ts`:

```ts
export default defineServerConfig({
  logging: {
    level: 'info',
    format: 'pretty',   // 'pretty' | 'json'
    file: true,         // writes to logs/dex.log (automatic size + daily UTC rotation)
    maxSizeBytes: 10 * 1024 * 1024,
    maxFiles: 7,
    captureConsole: true,
    logFetch: false,
  },
})
```

- `dexLoggerPlugin()`: Elysia middleware issuing/echoing `x-request-id`, attaching per-request `log`, and redacting raw request bodies on validation errors.
- `installConsoleCapture` / `installFetchLogging`: capture console output and outgoing `fetch` calls (with query strings and credentials stripped).
- `dexPrettyLogger({ ignore, includeQuery })`: lightweight request/response pretty logger.
