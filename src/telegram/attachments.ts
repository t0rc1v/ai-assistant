import type { ModelMessage, TextPart } from 'ai'
import {
  daytonaWorkspace,
  sandboxChatId,
  type DaytonaWorkspace,
} from '../daytona/workspace.js'
import {
  isNativelyReadableMediaType,
  parseTelegramFileUrl,
  sanitizeFilename,
} from './files.js'

export const MAX_EXTRACTED_ATTACHMENT_CHARS = 8_000

type UnknownRecord = Record<string, unknown>

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const truncate = (value: string, maxChars: number): string => {
  const characters = [...value]
  return characters.length <= maxChars
    ? value
    : `${characters.slice(0, maxChars - 1).join('')}…`
}

const fileUrlOf = (part: unknown): URL | null => {
  if (!isRecord(part) || part.type !== 'file') return null
  const data = part.data

  if (data instanceof URL) return data
  if (typeof data === 'string') {
    try {
      return new URL(data)
    } catch {
      return null
    }
  }
  if (isRecord(data) && data.type === 'url') {
    if (data.url instanceof URL) return data.url
    if (typeof data.url === 'string') {
      try {
        return new URL(data.url)
      } catch {
        return null
      }
    }
  }
  return null
}

/**
 * The model can receive images, PDFs, audio, video and text directly. Other
 * uploaded formats (DOCX, XLSX, PPTX, ...) are staged in the sandbox by the
 * channel download hook; convert their text here and replace the file part
 * with that text so every model/provider can read them.
 */
export const prepareAttachmentMessages = async (
  messages: ModelMessage[],
  sessionOrChatId: string,
  workspace: DaytonaWorkspace = daytonaWorkspace
): Promise<ModelMessage[]> => {
  const chatId = sandboxChatId(sessionOrChatId)
  let anyChanged = false
  const prepared: ModelMessage[] = []

  for (const message of messages) {
    if (message.role !== 'user' || !Array.isArray(message.content)) {
      prepared.push(message)
      continue
    }

    const nextContent: Exclude<typeof message.content, string> = []
    let messageChanged = false

    for (const part of message.content) {
      if (!isRecord(part) || part.type !== 'file') {
        nextContent.push(part)
        continue
      }

      const mediaType = typeof part.mediaType === 'string' ? part.mediaType : ''
      const url = fileUrlOf(part)
      const reference = url === null ? null : parseTelegramFileUrl(url)
      if (reference === null || isNativelyReadableMediaType(mediaType) || mediaType === '') {
        nextContent.push(part)
        continue
      }

      const filename = sanitizeFilename(
        typeof part.filename === 'string' && part.filename.length > 0
          ? part.filename
          : (reference.fileName ?? 'file')
      )

      try {
        const extracted = (
          await workspace.extractText(chatId, `uploads/${filename}`)
        ).trim()
        if (extracted.length > 0) {
          const textPart: TextPart = {
            type: 'text',
            text: `Text extracted from attached file "${filename}" (${mediaType}):\n\n${truncate(
              extracted,
              MAX_EXTRACTED_ATTACHMENT_CHARS
            )}`,
          }
          nextContent.push(textPart)
          messageChanged = true
          continue
        }
      } catch (error) {
        console.warn(
          `[telegram:attachments] could not extract text from ${filename}: ${
            error instanceof Error ? error.message : String(error)
          }`
        )
      }

      const note: TextPart = {
        type: 'text',
        text: `Attached file "${filename}" (${mediaType}) is stored in the sandbox workspace at uploads/${filename}. Its contents could not be read as text directly; use the sandbox tools to inspect or process it.`,
      }
      nextContent.push(note)
      messageChanged = true
    }

    if (messageChanged) anyChanged = true
    prepared.push(messageChanged ? { ...message, content: nextContent } : message)
  }

  return anyChanged ? prepared : messages
}
