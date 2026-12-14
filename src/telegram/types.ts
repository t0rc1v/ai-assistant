/**
 * Minimal subset of the Telegram Bot API objects used by this bot.
 * See https://core.telegram.org/bots/api#available-types
 */

export type TelegramUser = {
  id: number
  is_bot: boolean
  first_name: string
  username?: string
}

export type TelegramChat = {
  id: number
  type: 'private' | 'group' | 'supergroup' | 'channel'
  title?: string
  username?: string
}

export type TelegramMessage = {
  message_id: number
  date: number
  chat: TelegramChat
  from?: TelegramUser
  text?: string
  caption?: string
  [field: string]: unknown
}

export type TelegramUpdate = {
  update_id: number
  message?: TelegramMessage
  edited_message?: TelegramMessage
  [field: string]: unknown
}

/**
 * The event a Telegram webhook endpoint receives.
 *
 * This is the type the Trigger.dev endpoint is declared with, so `filter`
 * expressions, session keys and channel hooks are all checked against it at
 * build time. The webhook itself is registered with
 * `allowed_updates: ["message"]`, so only new messages are delivered.
 */
export type TelegramWebhookEvent = {
  update_id: number
  message?: TelegramMessage
}

export type WebhookInfo = {
  url: string
  has_custom_certificate: boolean
  pending_update_count: number
  ip_address?: string
  last_error_date?: number
  last_error_message?: string
  max_connections?: number
  allowed_updates?: string[]
}
