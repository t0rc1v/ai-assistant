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

/** A file known to Telegram, as returned by `getFile`. */
export type TelegramFile = {
  file_id: string
  file_unique_id?: string
  file_size?: number
  file_path?: string
}

export type TelegramDocument = {
  file_id: string
  file_unique_id?: string
  file_name?: string
  mime_type?: string
  file_size?: number
  file_path?: string
}

export type TelegramPhotoSize = {
  file_id: string
  file_unique_id?: string
  width: number
  height: number
  file_size?: number
  file_path?: string
}

export type TelegramAudio = {
  file_id: string
  file_unique_id?: string
  duration?: number
  performer?: string
  title?: string
  file_name?: string
  mime_type?: string
  file_size?: number
  file_path?: string
}

export type TelegramVoice = {
  file_id: string
  file_unique_id?: string
  duration?: number
  mime_type?: string
  file_size?: number
  file_path?: string
}

export type TelegramVideo = {
  file_id: string
  file_unique_id?: string
  width?: number
  height?: number
  duration?: number
  file_name?: string
  mime_type?: string
  file_size?: number
  file_path?: string
}

export type TelegramVideoNote = {
  file_id: string
  file_unique_id?: string
  length?: number
  duration?: number
  file_size?: number
  file_path?: string
}

export type TelegramAnimation = {
  file_id: string
  file_unique_id?: string
  width?: number
  height?: number
  duration?: number
  file_name?: string
  mime_type?: string
  file_size?: number
  file_path?: string
}

export type TelegramMessage = {
  message_id: number
  date: number
  chat: TelegramChat
  from?: TelegramUser
  text?: string
  caption?: string
  document?: TelegramDocument
  photo?: TelegramPhotoSize[]
  audio?: TelegramAudio
  voice?: TelegramVoice
  video?: TelegramVideo
  video_note?: TelegramVideoNote
  animation?: TelegramAnimation
  media_group_id?: string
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
  /**
   * Added by the Hono ingress after it verifies that the private-chat sender
   * belongs to a linked Clerk user. It is absent on a direct Telegram delivery.
   */
  clerkUserId?: string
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
