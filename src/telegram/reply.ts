import type { SendMessagePayload } from './api.js'
import type { TelegramMessage } from './types.js'

/** Telegram rejects `sendMessage` text longer than 4096 characters. */
export const MAX_MESSAGE_TEXT = 4096

/** Sent when a message carries no text the assistant can answer. */
export const NO_TEXT_REPLY =
  'I can only answer text messages for now — send me some text and I will reply.'

/** Sent when generation fails, so the chat is never left without an answer. */
export const FALLBACK_REPLY =
  'Sorry, I could not reply just now. Please try again in a moment.'

/**
 * Cut by Unicode code point rather than UTF-16 unit so an emoji at the
 * boundary is never split into half a surrogate pair.
 */
const truncate = (text: string, max: number): string => {
  const codePoints = [...text]
  return codePoints.length <= max ? text : `${codePoints.slice(0, max - 1).join('')}…`
}

/** The text of a message: its text, or the caption of a media message. */
export const getMessageText = (message: TelegramMessage): string =>
  (message.text ?? message.caption ?? '').trim()

/**
 * Turn generated text into the Bot API call that replies to `message`.
 *
 * No `parse_mode` is set, so the model's plain text arrives verbatim, and the
 * link preview is disabled to keep chat replies compact.
 */
export const planReply = (message: TelegramMessage, text: string): SendMessagePayload => ({
  chat_id: message.chat.id,
  text: truncate(text, MAX_MESSAGE_TEXT),
  link_preview_options: { is_disabled: true },
  reply_parameters: {
    message_id: message.message_id,
    allow_sending_without_reply: true,
  },
})
