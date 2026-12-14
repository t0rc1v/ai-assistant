import type { SendMessagePayload } from './api.js'
import type { TelegramMessage } from './types.js'

/** Telegram rejects `sendMessage` text longer than 4096 characters. */
export const MAX_MESSAGE_TEXT = 4096

/** Sent when a message carries no text the assistant can answer. */
export const NO_TEXT_REPLY =
  'I can work with text messages, photos, and documents — send me a message or a file and I will help.'

/** Sent instead of an answer when a turn fails, so the chat is never left without a reply. */
export const FALLBACK_REPLY =
  'Sorry, I could not reply just now. Please try again in a moment.'

/**
 * Where a reply goes: the chat it belongs to, and optionally the message it
 * answers. The channel connector stores this as the session's posting handle
 * (`bind`) so later turns can answer into the same chat without an event.
 */
export type ReplyTarget = {
  chatId: number | string
  replyToMessageId?: number
}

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

/** Answer the message that triggered a turn. */
export const toReplyTarget = (message: TelegramMessage): ReplyTarget => ({
  chatId: message.chat.id,
  replyToMessageId: message.message_id,
})

/** Quote a message when the target names one; bound turns have no message to quote. */
export const replyParametersFor = (target: ReplyTarget): {
  reply_parameters?: { message_id: number; allow_sending_without_reply: true }
} =>
  target.replyToMessageId === undefined
    ? {}
    : {
        reply_parameters: {
          message_id: target.replyToMessageId,
          allow_sending_without_reply: true,
        },
      }

/**
 * Turn generated text into the Bot API call that sends it.
 *
 * No `parse_mode` is set, so the model's plain text arrives verbatim, and the
 * link preview is disabled to keep chat replies compact. Quoting the triggering
 * message is skipped when there is none (a reply into a bound session).
 */
export const planReply = (target: ReplyTarget, text: string): SendMessagePayload => ({
  chat_id: target.chatId,
  text: truncate(text, MAX_MESSAGE_TEXT),
  link_preview_options: { is_disabled: true },
  ...replyParametersFor(target),
})
