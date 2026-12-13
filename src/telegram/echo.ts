import type { CopyMessagePayload, SendMessagePayload } from './api.js'
import type { TelegramMessage } from './types.js'

/** Telegram rejects `sendMessage` text longer than 4096 characters. */
export const MAX_MESSAGE_TEXT = 4096

export type EchoCall =
  | { method: 'sendMessage'; payload: SendMessagePayload }
  | { method: 'copyMessage'; payload: CopyMessagePayload }

/**
 * Cut by Unicode code point rather than UTF-16 unit so an emoji at the
 * boundary is never split into half a surrogate pair.
 */
const truncate = (text: string, max: number): string => {
  const codePoints = [...text]
  return codePoints.length <= max ? text : `${codePoints.slice(0, max - 1).join('')}…`
}

/**
 * Turn an incoming message into the Bot API call that echoes it back.
 *
 * Text messages (and media with a caption) are echoed with `sendMessage` so
 * the content arrives as plain text, with no `parse_mode` and no link preview.
 * Anything else — stickers, voice notes, polls, photos without a caption — is
 * copied back with `copyMessage`, which returns the original content as-is.
 */
export const planEcho = (message: TelegramMessage): EchoCall => {
  const replyParameters = {
    message_id: message.message_id,
    allow_sending_without_reply: true,
  }

  const content = message.text ?? message.caption

  if (typeof content === 'string' && content.trim().length > 0) {
    return {
      method: 'sendMessage',
      payload: {
        chat_id: message.chat.id,
        text: truncate(content, MAX_MESSAGE_TEXT),
        link_preview_options: { is_disabled: true },
        reply_parameters: replyParameters,
      },
    }
  }

  return {
    method: 'copyMessage',
    payload: {
      chat_id: message.chat.id,
      from_chat_id: message.chat.id,
      message_id: message.message_id,
      reply_parameters: replyParameters,
    },
  }
}
