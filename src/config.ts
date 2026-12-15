/**
 * Environment loading and validation.
 *
 * `.env` is loaded once, at module load, through Node's built-in loader.
 * Variables already present in the process environment win over the file,
 * which keeps deployment platforms in control of real configuration.
 */
const loadDotEnv = (): void => {
  if (typeof process.loadEnvFile !== 'function') return

  try {
    process.loadEnvFile()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

loadDotEnv()

export class ConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

const readEnv = (name: string): string | undefined => {
  const value = process.env[name]?.trim()
  return value ? value : undefined
}

const requireEnv = (name: string): string => {
  const value = readEnv(name)
  if (!value) throw new ConfigError(`Missing required environment variable: ${name}`)
  return value
}

export type TelegramConfig = {
  token: string
  webhookSecret: string
  apiBaseUrl: string
}

export type AiConfig = {
  /** AI Gateway credential, sent by the AI SDK as a bearer token. */
  apiKey: string
  /** Gateway model slug in `provider/model` form. */
  model: string
}

/**
 * Default model, picked from https://ai-gateway.vercel.sh/v1/models for its
 * tool use and vision support at a low price, with free-tier availability:
 * $0.20 per million input tokens, $1.25 per million output tokens, and a
 * 400K-token context. Set `AI_MODEL` to use a different slug.
 */
export const DEFAULT_AI_MODEL = 'openai/gpt-5.4-nano'

export const getTelegramBotToken = (): string => requireEnv('TELEGRAM_BOT_TOKEN')

/**
 * The secret Telegram sends as `X-Telegram-Bot-Api-Secret-Token` to the Hono
 * webhook route. It is registered with `setWebhook` as `secret_token`.
 */
export const getTelegramWebhookSecret = (): string =>
  requireEnv('TELEGRAM_WEBHOOK_SECRET')

/**
 * The Trigger.dev `telegram` endpoint's signing secret. The Hono route sends
 * it as `X-Telegram-Bot-Api-Secret-Token` when it forwards a linked user's
 * private-chat update to the endpoint.
 */
export const getTriggerTelegramWebhookSecret = (): string =>
  requireEnv('TRIGGER_TELEGRAM_WEBHOOK_SECRET')

/** The hosted Trigger.dev `telegram` endpoint that the Hono route forwards to. */
export const getTriggerTelegramWebhookUrl = (): string =>
  requireEnv('TRIGGER_TELEGRAM_WEBHOOK_URL')

export const getTelegramApiBaseUrl = (): string =>
  (readEnv('TELEGRAM_API_BASE_URL') ?? 'https://api.telegram.org').replace(/\/+$/, '')

/** Everything needed to register the webhook with Telegram and call the Bot API. */
export const getTelegramConfig = (): TelegramConfig => ({
  token: getTelegramBotToken(),
  webhookSecret: getTelegramWebhookSecret(),
  apiBaseUrl: getTelegramApiBaseUrl(),
})

/** The subset needed to call the Bot API (no webhook secret required). */
export const getTelegramApiConfig = (): Pick<TelegramConfig, 'token' | 'apiBaseUrl'> => ({
  token: getTelegramBotToken(),
  apiBaseUrl: getTelegramApiBaseUrl(),
})

export type ClerkOAuthConfig = {
  issuerUrl: string
  clientId: string
}

/** Secret key for Clerk Backend API reads such as a user's billing subscription. */
export const getClerkSecretKey = (): string => requireEnv('CLERK_SECRET_KEY')

/** The instance's Frontend API origin, e.g. `https://your-app.clerk.accounts.dev`. */
export const getClerkFrontendApiUrl = (): string =>
  requireEnv('CLERK_FRONTEND_API_URL').replace(/\/+$/, '')

/**
 * Optional base URL of Clerk's hosted Account Portal. When this is not set,
 * the portal URL is read from the Frontend API environment because the portal
 * can live on a different host (for example `<slug>.accounts.dev` while the
 * Frontend API is `<slug>.clerk.accounts.dev`).
 */
export const getClerkAccountPortalUrl = (): string | undefined => {
  const configured = readEnv('CLERK_ACCOUNT_PORTAL_URL')
  return configured?.replace(/\/+$/, '')
}

/**
 * Public OAuth app used for Clerk's Device Authorization Grant. The issuer is
 * the instance's Frontend API URL (for example
 * `https://your-app.clerk.accounts.dev`), where the OAuth endpoints live.
 */
export const getClerkOAuthConfig = (): ClerkOAuthConfig => ({
  issuerUrl: getClerkFrontendApiUrl(),
  clientId: requireEnv('CLERK_OAUTH_CLIENT_ID'),
})

export const getAiGatewayApiKey = (): string => requireEnv('AI_GATEWAY_API_KEY')

export const getAiModel = (): string => readEnv('AI_MODEL') ?? DEFAULT_AI_MODEL

/** Everything needed to generate a reply through the AI Gateway. */
export const getAiConfig = (): AiConfig => ({
  apiKey: getAiGatewayApiKey(),
  model: getAiModel(),
})

/**
 * Firecrawl credential for live web lookups. Tool discovery and structured
 * data providers require an API key, so the Telegram agent's lookup tools need
 * it in the Trigger.dev environment as well as in `.env` for local runs.
 */
export const getFirecrawlApiKey = (): string => requireEnv('FIRECRAWL_API_KEY')

/**
 * Daytona credential for the agent's isolated document/code sandboxes. The
 * Telegram worker reads it per use, so a missing key fails the sandbox tool
 * with a clear message instead of stopping the worker from booting.
 */
export const getDaytonaApiKey = (): string => requireEnv('DAYTONA_API_KEY')
