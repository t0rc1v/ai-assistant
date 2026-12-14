import { createHash } from 'node:crypto'
import type { TelegramMessage, TelegramPhotoSize } from './types.js'

/**
 * Telegram's cloud Bot API lets a bot download files of up to 20 MB through
 * `getFile`, and upload documents of up to 50 MB through `sendDocument`.
 * A self-hosted Bot API server raises both limits.
 */
export const TELEGRAM_MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024
export const TELEGRAM_MAX_UPLOAD_BYTES = 50 * 1024 * 1024

export type TelegramAttachmentKind =
  | 'document'
  | 'photo'
  | 'audio'
  | 'voice'
  | 'video'
  | 'video_note'
  | 'animation'

export type TelegramAttachment = {
  kind: TelegramAttachmentKind
  fileId: string
  fileUniqueId?: string
  fileName: string
  mimeType: string
  fileSize?: number
}

/**
 * Telegram file parts use this synthetic HTTPS URL inside the model message.
 * The channel's `download` hook intercepts it, calls `getFile` with the real
 * bot credentials, and returns the bytes to Trigger.dev and the model.
 */
export const TELEGRAM_FILE_URL_HOST = 'telegram-files.invalid'

export type TelegramFileReference = {
  fileId: string
  fileName?: string
  mimeType?: string
  chatId?: string
}

const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  txt: 'text/plain',
  text: 'text/plain',
  log: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  json: 'application/json',
  xml: 'application/xml',
  yaml: 'application/yaml',
  yml: 'application/yaml',
  html: 'text/html',
  htm: 'text/html',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  svg: 'image/svg+xml',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  rtf: 'application/rtf',
  zip: 'application/zip',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  opus: 'audio/opus',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
}

const EXTENSION_BY_MIME: Record<string, string> = {
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'text/csv': '.csv',
  'application/json': '.json',
  'application/xml': '.xml',
  'text/html': '.html',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'audio/mpeg': '.mp3',
  'audio/ogg': '.ogg',
  'audio/wav': '.wav',
  'audio/mp4': '.m4a',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'application/zip': '.zip',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.ms-powerpoint': '.ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
}

const extensionOf = (fileName: string): string => {
  const dot = fileName.lastIndexOf('.')
  return dot > 0 && dot < fileName.length - 1
    ? fileName.slice(dot + 1).toLowerCase()
    : ''
}

export const mimeTypeFromFileName = (fileName: string): string | undefined =>
  MIME_BY_EXTENSION[extensionOf(fileName)]

/** The MIME type declared by Telegram, or inferred from the file name. */
export const resolveAttachmentMimeType = (
  declared: string | undefined,
  fileName: string,
  fallback: string
): string => {
  const cleaned = declared?.trim()
  if (cleaned && cleaned.toLowerCase() !== 'application/octet-stream') return cleaned
  return mimeTypeFromFileName(fileName) ?? cleaned ?? fallback
}

export const extensionForMimeType = (mimeType: string): string =>
  EXTENSION_BY_MIME[mimeType.toLowerCase().split(';')[0]!.trim()] ?? ''

const shortHash = (value: string): string =>
  createHash('sha256').update(value).digest('hex').slice(0, 12)

const fileToken = (fileUniqueId: string | undefined, fileId: string): string => {
  const safe = fileUniqueId?.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32)
  return safe && safe.length > 0 ? safe : shortHash(fileId)
}

/**
 * Make an uploaded file name safe to use as a path segment inside the
 * sandbox. Keeps the original name (including its extension) when possible.
 */
export const sanitizeFilename = (value: string, fallback = 'file'): string => {
  const base = value.split(/[\\/]/).pop() ?? ''
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f"<>:|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 120)

  return cleaned.length > 0 ? cleaned : fallback
}

const namedFile = (
  kind: TelegramAttachmentKind,
  declaredName: string | undefined,
  fileUniqueId: string | undefined,
  fileId: string,
  mimeType: string,
  fallbackMime: string
): { fileName: string; mimeType: string } => {
  const original = declaredName?.trim()
  const baseName =
    original && original.length > 0
      ? original
      : `${kind.replace('_', '-')}-${fileToken(fileUniqueId, fileId)}${extensionForMimeType(mimeType || fallbackMime) || '.bin'}`
  const resolvedName = sanitizeFilename(baseName, `${kind}-${shortHash(fileId)}`)
  return {
    fileName: resolvedName,
    mimeType: resolveAttachmentMimeType(mimeType, resolvedName, fallbackMime),
  }
}

const largestPhoto = (sizes: TelegramPhotoSize[] | undefined): TelegramPhotoSize | undefined => {
  if (!Array.isArray(sizes) || sizes.length === 0) return undefined
  return sizes.reduce((best, current) => {
    const bestPixels = (best.width ?? 0) * (best.height ?? 0)
    const currentPixels = (current.width ?? 0) * (current.height ?? 0)
    if (currentPixels !== bestPixels) return currentPixels > bestPixels ? current : best
    return (current.file_size ?? 0) >= (best.file_size ?? 0) ? current : best
  })
}

/**
 * Every file-like attachment on a Telegram message, normalized to one shape.
 * Telegram sends an animation as both `animation` and `document`; it is
 * reported once, as an animation.
 */
export const getMessageAttachments = (message: TelegramMessage): TelegramAttachment[] => {
  const attachments: TelegramAttachment[] = []

  if (message.animation) {
    const mimeType = resolveAttachmentMimeType(
      message.animation.mime_type,
      message.animation.file_name ?? '',
      'video/mp4'
    )
    const { fileName, mimeType: resolved } = namedFile(
      'animation',
      message.animation.file_name,
      message.animation.file_unique_id,
      message.animation.file_id,
      mimeType,
      'video/mp4'
    )
    attachments.push({
      kind: 'animation',
      fileId: message.animation.file_id,
      fileUniqueId: message.animation.file_unique_id,
      fileName,
      mimeType: resolved,
      fileSize: message.animation.file_size,
    })
  }

  if (
    message.document &&
    !(
      message.animation &&
      message.animation.file_unique_id === message.document.file_unique_id &&
      message.animation.file_id === message.document.file_id
    )
  ) {
    const { fileName, mimeType } = namedFile(
      'document',
      message.document.file_name,
      message.document.file_unique_id,
      message.document.file_id,
      resolveAttachmentMimeType(
        message.document.mime_type,
        message.document.file_name ?? '',
        'application/octet-stream'
      ),
      'application/octet-stream'
    )
    attachments.push({
      kind: 'document',
      fileId: message.document.file_id,
      fileUniqueId: message.document.file_unique_id,
      fileName,
      mimeType,
      fileSize: message.document.file_size,
    })
  }

  const photo = largestPhoto(message.photo)
  if (photo) {
    const { fileName } = namedFile(
      'photo',
      undefined,
      photo.file_unique_id,
      photo.file_id,
      'image/jpeg',
      'image/jpeg'
    )
    attachments.push({
      kind: 'photo',
      fileId: photo.file_id,
      fileUniqueId: photo.file_unique_id,
      fileName,
      mimeType: 'image/jpeg',
      fileSize: photo.file_size,
    })
  }

  if (message.audio) {
    const mimeType = resolveAttachmentMimeType(
      message.audio.mime_type,
      message.audio.file_name ?? '',
      'audio/mpeg'
    )
    const { fileName, mimeType: resolved } = namedFile(
      'audio',
      message.audio.file_name,
      message.audio.file_unique_id,
      message.audio.file_id,
      mimeType,
      'audio/mpeg'
    )
    attachments.push({
      kind: 'audio',
      fileId: message.audio.file_id,
      fileUniqueId: message.audio.file_unique_id,
      fileName,
      mimeType: resolved,
      fileSize: message.audio.file_size,
    })
  }

  if (message.voice) {
    const { fileName } = namedFile(
      'voice',
      undefined,
      message.voice.file_unique_id,
      message.voice.file_id,
      resolveAttachmentMimeType(message.voice.mime_type, '', 'audio/ogg'),
      'audio/ogg'
    )
    attachments.push({
      kind: 'voice',
      fileId: message.voice.file_id,
      fileUniqueId: message.voice.file_unique_id,
      fileName,
      mimeType: resolveAttachmentMimeType(message.voice.mime_type, '', 'audio/ogg'),
      fileSize: message.voice.file_size,
    })
  }

  if (message.video) {
    const mimeType = resolveAttachmentMimeType(
      message.video.mime_type,
      message.video.file_name ?? '',
      'video/mp4'
    )
    const { fileName, mimeType: resolved } = namedFile(
      'video',
      message.video.file_name,
      message.video.file_unique_id,
      message.video.file_id,
      mimeType,
      'video/mp4'
    )
    attachments.push({
      kind: 'video',
      fileId: message.video.file_id,
      fileUniqueId: message.video.file_unique_id,
      fileName,
      mimeType: resolved,
      fileSize: message.video.file_size,
    })
  }

  if (message.video_note) {
    const { fileName } = namedFile(
      'video_note',
      undefined,
      message.video_note.file_unique_id,
      message.video_note.file_id,
      'video/mp4',
      'video/mp4'
    )
    attachments.push({
      kind: 'video_note',
      fileId: message.video_note.file_id,
      fileUniqueId: message.video_note.file_unique_id,
      fileName,
      mimeType: 'video/mp4',
      fileSize: message.video_note.file_size,
    })
  }

  return attachments
}

/** A message is answerable when it has text, a caption, or a downloadable attachment. */
export const hasAnswerableContent = (message: TelegramMessage): boolean =>
  (message.text?.trim().length ?? 0) > 0 ||
  (message.caption?.trim().length ?? 0) > 0 ||
  getMessageAttachments(message).length > 0

export const buildTelegramFileUrl = (input: {
  fileId: string
  fileName: string
  mimeType: string
  chatId: number | string
}): string => {
  const url = new URL(
    `https://${TELEGRAM_FILE_URL_HOST}/file/${encodeURIComponent(input.fileId)}`
  )
  url.searchParams.set('name', input.fileName)
  url.searchParams.set('type', input.mimeType)
  url.searchParams.set('chat', String(input.chatId))
  return url.toString()
}

/** Parse a synthetic Telegram file URL; returns null for any other URL. */
export const parseTelegramFileUrl = (url: URL): TelegramFileReference | null => {
  if (url.protocol !== 'https:' || url.hostname !== TELEGRAM_FILE_URL_HOST) return null

  const prefix = '/file/'
  if (!url.pathname.startsWith(prefix)) return null

  const encoded = url.pathname.slice(prefix.length)
  if (encoded.length === 0 || encoded.includes('/')) return null

  let fileId: string
  try {
    fileId = decodeURIComponent(encoded)
  } catch {
    return null
  }
  if (fileId.length === 0) return null

  const optional = (name: string): string | undefined => {
    const value = url.searchParams.get(name)?.trim()
    return value && value.length > 0 ? value : undefined
  }

  return {
    fileId,
    fileName: optional('name'),
    mimeType: optional('type'),
    chatId: optional('chat'),
  }
}

/**
 * Whether the model can receive this file directly as a file part. Office
 * documents and other binary formats are instead staged in the sandbox and
 * converted to text before the model call.
 */
export const isNativelyReadableMediaType = (mediaType: string): boolean => {
  const type = mediaType.toLowerCase().split(';')[0]!.trim()
  if (type.length === 0) return false
  if (type === 'image/svg+xml') return false
  return (
    type === 'application/pdf' ||
    type === 'application/json' ||
    type === 'application/xml' ||
    type.startsWith('image/') ||
    type.startsWith('audio/') ||
    type.startsWith('video/') ||
    type.startsWith('text/')
  )
}

export const formatBytes = (bytes: number | undefined): string => {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return 'unknown size'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export const formatAttachmentList = (attachments: readonly TelegramAttachment[]): string =>
  attachments
    .map(
      (attachment) =>
        `- ${attachment.fileName} (${attachment.mimeType}, ${formatBytes(attachment.fileSize)})`
    )
    .join('\n')
