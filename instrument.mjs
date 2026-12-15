import * as Sentry from '@sentry/node'

// Sentry loads through `--import` before the app, so load `.env` here too.
// Variables set by the runtime or hosting platform take precedence.
if (typeof process.loadEnvFile === 'function') {
  try {
    process.loadEnvFile()
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
}

const environment =
  process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV ?? 'development'
const configuredSampleRate = Number.parseFloat(
  process.env.SENTRY_TRACES_SAMPLE_RATE ?? ''
)
const tracesSampleRate = Number.isFinite(configuredSampleRate)
  ? Math.min(1, Math.max(0, configuredSampleRate))
  : environment === 'production'
    ? 0.1
    : 1

if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment,
    release: process.env.SENTRY_RELEASE,
    tracesSampleRate,
    integrations: [
      Sentry.consoleLoggingIntegration({ levels: ['warn', 'error'] }),
    ],
    // Telegram updates, Clerk user ids, and credentials can appear in request
    // data. Keep errors, stack traces, routes, spans, and logs; leave content
    // and identifiers out of Sentry.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      genAI: { inputs: false, outputs: false },
      databaseQueryData: false,
      stackFrameVariables: false,
    },
  })
}
