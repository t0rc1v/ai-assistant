import { getTelegramApiConfig, type TelegramConfig } from '../config.js'
import type { TelegramFile, TelegramMessage, TelegramUser, WebhookInfo } from './types.js'

export type ReplyParameters = {
  message_id: number
  allow_sending_without_reply?: boolean
}

export type SendMessagePayload = {
  chat_id: number | string
  text: string
  link_preview_options?: { is_disabled?: boolean }
  reply_parameters?: ReplyParameters
}

/** A file uploaded to Telegram through multipart/form-data. */
export type TelegramInputFile = {
  data: Uint8Array
  filename: string
  mimeType?: string
}

export type SendDocumentPayload = {
  chat_id: number | string
  document: TelegramInputFile
  caption?: string
  reply_parameters?: ReplyParameters
}

export type SetWebhookPayload = {
  url: string
  secret_token?: string
  allowed_updates?: string[]
  max_connections?: number
  drop_pending_updates?: boolean
}

/** The Bot API method the webhook needs; swapped for a fake in tests. */
export type MessageSender = {
  sendMessage: (payload: SendMessagePayload) => Promise<unknown>
}

type TelegramEnvelope<T> = {
  ok: boolean
  result?: T
  error_code?: number
  description?: string
  parameters?: { retry_after?: number }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

const REQUEST_TIMEOUT_MS = 10_000
const UPLOAD_TIMEOUT_MS = 120_000
const DOWNLOAD_TIMEOUT_MS = 60_000

/**
 * A failed Bot API call. Deliberately never carries the request URL: the URL
 * contains the bot token, and these messages end up in logs.
 */
export class TelegramApiError extends Error {
  readonly method: string
  readonly description: string
  readonly errorCode: number | undefined
  readonly retryAfter: number | undefined

  constructor(
    method: string,
    description: string,
    errorCode?: number,
    retryAfter?: number
  ) {
    super(`Telegram Bot API ${method} failed: ${description}`)
    this.name = 'TelegramApiError'
    this.method = method
    this.description = description
    this.errorCode = errorCode
    this.retryAfter = retryAfter
  }
}

export class TelegramApi implements MessageSender {
  readonly #token: string
  readonly #apiBaseUrl: string
  readonly #fetch: FetchLike

  constructor(config: Pick<TelegramConfig, 'token' | 'apiBaseUrl'> = getTelegramApiConfig(), fetchImpl: FetchLike = fetch) {
    this.#token = config.token
    this.#apiBaseUrl = config.apiBaseUrl
    this.#fetch = fetchImpl
  }

  async call<T>(method: string, payload: object = {}): Promise<T> {
    let response: Response

    try {
      response = await this.#fetch(`${this.#apiBaseUrl}/bot${this.#token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch (error) {
      throw new TelegramApiError(method, `request failed: ${(error as Error).message}`)
    }

    return this.#parseResponse<T>(method, response)
  }

  async #callMultipart<T>(method: string, body: FormData): Promise<T> {
    let response: Response

    try {
      response = await this.#fetch(`${this.#apiBaseUrl}/bot${this.#token}/${method}`, {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
      })
    } catch (error) {
      throw new TelegramApiError(method, `request failed: ${(error as Error).message}`)
    }

    return this.#parseResponse<T>(method, response)
  }

  async #parseResponse<T>(method: string, response: Response): Promise<T> {
    const body = (await response.json().catch(() => undefined)) as TelegramEnvelope<T> | undefined

    if (!body) {
      throw new TelegramApiError(method, `invalid response (HTTP ${response.status})`, response.status)
    }

    if (!body.ok) {
      throw new TelegramApiError(
        method,
        body.description ?? `HTTP ${response.status}`,
        body.error_code ?? response.status,
        body.parameters?.retry_after
      )
    }

    return body.result as T
  }

  sendMessage(payload: SendMessagePayload): Promise<TelegramMessage> {
    return this.call<TelegramMessage>('sendMessage', payload)
  }

  sendDocument(payload: SendDocumentPayload): Promise<TelegramMessage> {
    const form = new FormData()
    form.set('chat_id', String(payload.chat_id))
    if (payload.caption !== undefined) form.set('caption', payload.caption)
    if (payload.reply_parameters !== undefined) {
      form.set('reply_parameters', JSON.stringify(payload.reply_parameters))
    }
    form.set(
      'document',
      new Blob([new Uint8Array(payload.document.data)], {
        type: payload.document.mimeType ?? 'application/octet-stream',
      }),
      payload.document.filename
    )
    return this.#callMultipart<TelegramMessage>('sendDocument', form)
  }

  getFile(fileId: string): Promise<TelegramFile> {
    return this.call<TelegramFile>('getFile', { file_id: fileId })
  }

  /**
   * Download a file returned by `getFile`. The bot token is in the request URL,
   * so failures are reported without ever including that URL.
   */
  async downloadFile(filePath: string): Promise<Uint8Array> {
    const encodedPath = filePath
      .replace(/^\/+/, '')
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/')

    let response: Response
    try {
      response = await this.#fetch(
        `${this.#apiBaseUrl}/file/bot${this.#token}/${encodedPath}`,
        {
          method: 'GET',
          signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
        }
      )
    } catch (error) {
      throw new TelegramApiError('downloadFile', `request failed: ${(error as Error).message}`)
    }

    if (!response.ok) {
      throw new TelegramApiError(
        'downloadFile',
        `download failed (HTTP ${response.status})`,
        response.status
      )
    }

    try {
      return new Uint8Array(await response.arrayBuffer())
    } catch (error) {
      throw new TelegramApiError(
        'downloadFile',
        `could not read response: ${(error as Error).message}`
      )
    }
  }

  getMe(): Promise<TelegramUser> {
    return this.call<TelegramUser>('getMe')
  }

  getWebhookInfo(): Promise<WebhookInfo> {
    return this.call<WebhookInfo>('getWebhookInfo')
  }

  setWebhook(payload: SetWebhookPayload): Promise<boolean> {
    return this.call<boolean>('setWebhook', payload)
  }

  deleteWebhook(payload: { drop_pending_updates?: boolean } = {}): Promise<boolean> {
    return this.call<boolean>('deleteWebhook', payload)
  }
}
