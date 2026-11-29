/** Minimal leveled logger; no dependencies, no colours, stderr by default. */

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 }

export function createLogger({ level = 'info', stream = process.stderr, scope = '' } = {}) {
  const threshold = LEVELS[level] ?? LEVELS.info

  const write = (name, message) => {
    if ((LEVELS[name] ?? 0) < threshold) return
    const prefix = scope ? `[${scope}] ` : ''
    try {
      stream.write(`${new Date().toISOString()} ${name.toUpperCase().padEnd(5)} ${prefix}${message}\n`)
    } catch {
      /* stderr gone; nothing sensible to do */
    }
  }

  const logger = {
    level,
    debug: (message) => write('debug', message),
    info: (message) => write('info', message),
    warn: (message) => write('warn', message),
    error: (message) => write('error', message),
    child: (childScope) => createLogger({ level, stream, scope: childScope }),
  }
  return logger
}
