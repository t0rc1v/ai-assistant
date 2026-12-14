import type { UIMessage } from 'ai'
import {
  TELEGRAM_MAX_DOWNLOAD_BYTES,
  buildTelegramFileUrl,
  formatAttachmentList,
  getMessageAttachments,
  hasAnswerableContent,
} from './files.js'
import { getMessageText } from './reply.js'
import type { TelegramMessage, TelegramWebhookEvent } from './types.js'
import { getIncomingMessage } from './update.js'

export type TelegramInboundMessage = {
  message: UIMessage
  externalUserId?: string
  externalMessageId?: string
}

const manifestText = (message: TelegramMessage): string => {
  const attachments = getMessageAttachments(message)
  const lines: string[] = []
  const caption = getMessageText(message)
  if (caption.length > 0) lines.push(caption)

  if (attachments.length > 0) {
    const downloadable = attachments.filter(
      (attachment) =>
        attachment.fileSize === undefined || attachment.fileSize <= TELEGRAM_MAX_DOWNLOAD_BYTES
    )
    const tooLarge = attachments.filter(
      (attachment) =>
        attachment.fileSize !== undefined && attachment.fileSize > TELEGRAM_MAX_DOWNLOAD_BYTES
    )

    if (lines.length > 0) lines.push('')
    lines.push(
      attachments.length === 1
        ? 'The user attached a file:'
        : `The user attached ${attachments.length} files:`
    )
    lines.push(formatAttachmentList(attachments))

    if (downloadable.length > 0) {
      lines.push(
        'The attached file(s) are available in the sandbox workspace under uploads/ with the file name(s) shown above. Use the sandbox tools to inspect, read, edit, or convert them. When the user asks for a file back, call sandbox_send_file with its workspace path.'
      )
    }
    if (tooLarge.length > 0) {
      lines.push(
        `Too large to download through the Telegram Bot API (over 20 MB): ${tooLarge
          .map((attachment) => attachment.fileName)
          .join(', ')}. Tell the user briefly if that file cannot be handled.`
      )
    }
  }

  return lines.join('\n').trim()
}

/**
 * Map a Telegram webhook update to the user message for a channel turn.
 *
 * Text messages keep their plain text. Media messages carry their caption (or
 * an attachment manifest when there is none) plus a file part for every
 * attachment Telegram lets the bot download. The file part's synthetic URL is
 * resolved by the channel's `download` hook, which also stages the bytes in
 * the Clerk-scoped sandbox workspace.
 */
export const toInboundChannelMessage = (
  event: TelegramWebhookEvent
): TelegramInboundMessage | '' => {
  const message = getIncomingMessage(event)
  if (message === null || !hasAnswerableContent(message)) return ''

  // Files are staged under the Clerk user once the message came through the
  // linked-user ingress. The fallback keeps the direct delivery path usable
  // while Hono is being deployed ahead of the Telegram webhook switch.
  const sandboxScope = event.clerkUserId || String(message.chat.id)
  const text = manifestText(message)
  const parts: UIMessage['parts'] = []
  if (text.length > 0) parts.push({ type: 'text', text })

  for (const attachment of getMessageAttachments(message)) {
    if (
      attachment.fileSize !== undefined &&
      attachment.fileSize > TELEGRAM_MAX_DOWNLOAD_BYTES
    ) {
      continue
    }

    parts.push({
      type: 'file',
      filename: attachment.fileName,
      mediaType: attachment.mimeType,
      url: buildTelegramFileUrl({
        fileId: attachment.fileId,
        fileName: attachment.fileName,
        mimeType: attachment.mimeType,
        chatId: sandboxScope,
      }),
    })
  }

  const uiMessage: UIMessage = {
    id: `telegram-${event.update_id}`,
    role: 'user',
    parts,
  }

  return {
    message: uiMessage,
    ...(message.from === undefined ? {} : { externalUserId: String(message.from.id) }),
    externalMessageId: String(message.message_id),
  }
}
