import { tasks } from '@trigger.dev/sdk'
import * as Sentry from '@sentry/node'

const dsn = process.env.SENTRY_DSN?.trim()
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

if (dsn) {
  // Trigger.dev runs its own OpenTelemetry, so keep Sentry's default
  // integrations off. AI spans still need Sentry's conversation grouping hook.
  const conversationIdIntegration = Sentry.getDefaultIntegrations({
    tracesSampleRate,
  }).find((integration) => integration.name === 'ConversationId')

  Sentry.init({
    // Trigger.dev already runs its own OpenTelemetry instrumentation. Keep
    // Sentry focused on task failures and AI SDK spans.
    defaultIntegrations: false,
    dsn,
    environment,
    release: process.env.SENTRY_RELEASE,
    tracesSampleRate,
    integrations: [
      Sentry.vercelAIIntegration({
        recordInputs: false,
        recordOutputs: false,
      }),
      ...(conversationIdIntegration ? [conversationIdIntegration] : []),
    ],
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
    const triggerEnvironment = ctx.environment.type.toLowerCase()
    const deploymentVersion = ctx.deployment?.version

    Sentry.withScope((scope) => {
      scope.setTag('trigger.task', task)
      scope.setTag('trigger.environment', triggerEnvironment)
      scope.setContext('trigger', {
        runId: ctx.run.id,
        attempt: ctx.attempt.number,
        environment: triggerEnvironment,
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
