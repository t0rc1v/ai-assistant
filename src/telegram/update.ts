import type { TelegramMessage } from './types.js'

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Narrow an untrusted webhook payload to a message the bot can answer.
 * Returns null for updates that carry no message (poll, reaction, chat member
 * changes, ...) or for a malformed `message` field.
 */
export const getIncomingMessage = (update: unknown): TelegramMessage | null => {
  if (!isRecord(update)) return null

  const { message } = update
  if (!isRecord(message)) return null

  const { chat } = message
  if (!isRecord(chat) || typeof chat.id !== 'number') return null
  if (typeof message.message_id !== 'number') return null

  return message as TelegramMessage
}
