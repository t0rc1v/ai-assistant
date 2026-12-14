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
 * Default model, picked from https://ai-gateway.vercel.sh/v1/models as a
 * low-cost broadly available chat model: $0.10 per million input tokens and
 * $0.40 per million output tokens, a 1M-token context, vision input, tool use
 * and structured output. Set `AI_MODEL` to use a different slug.
 */
export const DEFAULT_AI_MODEL = 'deepseek/deepseek-v4.1-flash-1214'

export const getTelegramBotToken = (): string => requireEnv('TELEGRAM_BOT_TOKEN')

/**
 * The Trigger.dev `telegram` endpoint's signing secret. It is registered with
 * Telegram as `secret_token` and comes back as the
 * `X-Telegram-Bot-Api-Secret-Token` header, which the endpoint verifies.
 */
export const getTelegramWebhookSecret = (): string =>
  requireEnv('TRIGGER_TELEGRAM_WEBHOOK_SECRET')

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
