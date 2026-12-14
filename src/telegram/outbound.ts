import type { ChannelMessage, ChannelReply } from '@trigger.dev/sdk/ai'
import type { UIMessage } from 'ai'

/** A file produced in a sandbox, ready to be uploaded back to Telegram. */
export type TelegramOutboundFile = {
  sandboxId: string
  path: string
  filename: string
  mimeType: string
  size?: number
}

type UnknownRecord = Record<string, unknown>

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isOutboundFile = (value: unknown): value is TelegramOutboundFile => {
  if (!isRecord(value)) return false
  return (
    typeof value.sandboxId === 'string' &&
    value.sandboxId.length > 0 &&
    typeof value.path === 'string' &&
    value.path.length > 0 &&
    typeof value.filename === 'string' &&
    value.filename.length > 0 &&
    typeof value.mimeType === 'string' &&
    value.mimeType.length > 0 &&
    (value.size === undefined || typeof value.size === 'number')
  )
}

/**
 * Collect files that tools queued for delivery. The `sandbox_send_file` tool
 * returns `{ attachments: [...] }`; every output-available tool part is
 * inspected so the egress does not depend on the tool name.
 */
export const extractDeliveredFiles = (message: UIMessage): TelegramOutboundFile[] => {
  const files: TelegramOutboundFile[] = []
  const seen = new Set<string>()

  for (const rawPart of message.parts ?? []) {
    if (!isRecord(rawPart)) continue
    const part: UnknownRecord = rawPart
    if (part.state !== 'output-available') continue
    if (part.type !== 'dynamic-tool' && !`${String(part.type)}`.startsWith('tool-')) {
      continue
    }

    const output = part.output
    if (!isRecord(output) || !Array.isArray(output.attachments)) continue

    for (const candidate of output.attachments) {
      if (!isOutboundFile(candidate)) continue
      const key = `${candidate.sandboxId}:${candidate.path}`
      if (seen.has(key)) continue
      seen.add(key)
      files.push(candidate)
    }
  }

  return files
}

/** Map the agent's turn reply to the Telegram egress message. */
export const planTelegramOutbound = (reply: ChannelReply): ChannelMessage | null => {
  const files = extractDeliveredFiles(reply.message)
  const text = reply.text.trim()
  if (text.length === 0 && files.length === 0) return null

  return {
    text: reply.text,
    ...(files.length > 0 ? { files } : {}),
  }
}

/** Read files queued on a Telegram egress message, validating their shape. */
export const telegramOutboundFiles = (message: ChannelMessage): TelegramOutboundFile[] => {
  const value = message.files
  if (!Array.isArray(value)) return []
  return value.filter(isOutboundFile)
}
