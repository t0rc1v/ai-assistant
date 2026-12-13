import { getTelegramApiConfig, type TelegramConfig } from '../config.js'
import type { TelegramMessage, TelegramUser, WebhookInfo } from './types.js'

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

export type CopyMessagePayload = {
  chat_id: number | string
  from_chat_id: number | string
  message_id: number
  reply_parameters?: ReplyParameters
}

export type SetWebhookPayload = {
  url: string
  secret_token?: string
  allowed_updates?: string[]
  max_connections?: number
  drop_pending_updates?: boolean
}

/** The two Bot API methods an echo bot needs; swapped for a fake in tests. */
export type EchoSender = {
  sendMessage: (payload: SendMessagePayload) => Promise<unknown>
  copyMessage: (payload: CopyMessagePayload) => Promise<unknown>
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

export class TelegramApi implements EchoSender {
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

  copyMessage(payload: CopyMessagePayload): Promise<TelegramMessage> {
    return this.call<TelegramMessage>('copyMessage', payload)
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
