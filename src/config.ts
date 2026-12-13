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

export const getTelegramBotToken = (): string => requireEnv('TELEGRAM_BOT_TOKEN')

export const getTelegramWebhookSecret = (): string => requireEnv('TELEGRAM_WEBHOOK_SECRET')

export const getTelegramApiBaseUrl = (): string =>
  (readEnv('TELEGRAM_API_BASE_URL') ?? 'https://api.telegram.org').replace(/\/+$/, '')

/** Everything the webhook route needs to authenticate and reply. */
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
