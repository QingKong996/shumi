import pino from 'pino'

import type { CoreLogger, LogFields } from '../../core'

export function createPinoLogger(): CoreLogger {
  const isDev = process.env.NODE_ENV !== 'production'
  const instance = pino({
    level: process.env.LOG_LEVEL ?? (isDev ? 'debug' : 'info'),
    transport: isDev
      ? {
          target: 'pino-pretty',
          options: {
            colorize: true,
            translateTime: 'HH:MM:ss',
            ignore: 'pid,hostname'
          }
        }
      : undefined
  })

  return {
    debug: (fields: LogFields, message: string) => instance.debug(fields, message),
    info: (fields: LogFields, message: string) => instance.info(fields, message),
    warn: (fields: LogFields, message: string) => instance.warn(fields, message),
    error: (fields: LogFields, message: string) => instance.error(fields, message),
    fatal: (fields: LogFields, message: string) => instance.fatal(fields, message)
  }
}

export const pinoLogger: CoreLogger = createPinoLogger()
