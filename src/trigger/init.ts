import { tasks } from '@trigger.dev/sdk'
import * as Sentry from '@sentry/node'

const dsn = process.env.SENTRY_DSN?.trim()

if (dsn) {
  Sentry.init({
    // Trigger.dev already runs its own OpenTelemetry instrumentation. Keep
    // Sentry focused on task failures and their stack traces.
    defaultIntegrations: false,
    dsn,
    environment:
      process.env.SENTRY_ENVIRONMENT ??
      process.env.NODE_ENV ??
      'development',
    release: process.env.SENTRY_RELEASE,
    beforeSend(event) {
      const trigger = event.contexts?.trigger as
        | { environment?: string; release?: string }
        | undefined
      if (trigger?.environment) event.environment = trigger.environment
      if (trigger?.release) event.release = trigger.release
      return event
    },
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

  tasks.onFailure(async ({ error, task, ctx }) => {
    const environment = ctx.environment.type.toLowerCase()
    const deploymentVersion = ctx.deployment?.version

    Sentry.withScope((scope) => {
      scope.setTag('trigger.task', task)
      scope.setTag('trigger.environment', environment)
      scope.setContext('trigger', {
        runId: ctx.run.id,
        attempt: ctx.attempt.number,
        environment,
        environmentSlug: ctx.environment.slug,
        ...(deploymentVersion
          ? { release: `ai-assistant@${deploymentVersion}` }
          : {}),
      })
      Sentry.captureException(error)
    })

    await Sentry.flush(2000)
  })
}
