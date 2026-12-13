import { timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { Context } from 'hono'
import { ConfigError, getTelegramApiConfig, getTelegramWebhookSecret } from '../config.js'
import { TelegramApi, TelegramApiError, type EchoSender } from '../telegram/api.js'
import { planEcho } from '../telegram/echo.js'
import { getEchoableMessage, isRecord } from '../telegram/update.js'

/**
 * Header Telegram adds to every webhook request when `secret_token` was set
 * in `setWebhook`. See https://core.telegram.org/bots/api#setwebhook
 */
export const TELEGRAM_SECRET_HEADER = 'X-Telegram-Bot-Api-Secret-Token'

/** Real updates are a few KB; anything larger is not a Telegram update. */
const MAX_UPDATE_BYTES = 1024 * 1024

const unauthorized = (c: Context) => c.json({ ok: false, error: 'Unauthorized' }, 401)

const configurationError = (c: Context, error: unknown) => {
  console.error('[telegram] configuration error:', error instanceof Error ? error.message : error)
  return c.json({ ok: false, error: 'Telegram bot is not configured' }, 500)
}

/**
 * Compare in constant time so a wrong secret cannot be recovered byte by byte.
 * Lengths are compared first because `timingSafeEqual` throws on mismatched
 * buffers.
 */
const secretMatches = (provided: string | undefined, expected: string): boolean => {
  if (provided === undefined) return false

  const providedBytes = Buffer.from(provided, 'utf8')
  const expectedBytes = Buffer.from(expected, 'utf8')

  return (
    providedBytes.length === expectedBytes.length && timingSafeEqual(providedBytes, expectedBytes)
  )
}

export type TelegramRoutesDeps = {
  /** Overrides `TELEGRAM_WEBHOOK_SECRET`; used by tests. */
  secret?: string
  /** Overrides the real Bot API client; used by tests. */
  sender?: EchoSender
}

export const createTelegramRoutes = (deps: TelegramRoutesDeps = {}) => {
  const app = new Hono()

  app.post('/webhook', bodyLimit({ maxSize: MAX_UPDATE_BYTES }), async (c) => {
    // Reject anonymously before touching configuration or the body: a request
    // without the header did not come from a webhook we registered.
    const providedSecret = c.req.header(TELEGRAM_SECRET_HEADER)
    if (providedSecret === undefined) return unauthorized(c)

    let secret = deps.secret
    if (secret === undefined) {
      try {
        secret = getTelegramWebhookSecret()
      } catch (error) {
        return configurationError(c, error)
      }
    }
    if (!secretMatches(providedSecret, secret)) return unauthorized(c)

    const body: unknown = await c.req.json().catch(() => undefined)
    if (!isRecord(body)) return c.json({ ok: false, error: 'Expected a JSON object' }, 400)

    const message = getEchoableMessage(body)
    if (message === null) {
      return c.json({ ok: true, echoed: false, reason: 'update carries no echoable message' })
    }

    let sender = deps.sender
    if (sender === undefined) {
      try {
        sender = new TelegramApi(getTelegramApiConfig())
      } catch (error) {
        return configurationError(c, error)
      }
    }

    const updateId = typeof body.update_id === 'number' ? body.update_id : undefined
    const call = planEcho(message)

    try {
      if (call.method === 'sendMessage') {
        await sender.sendMessage(call.payload)
      } else {
        await sender.copyMessage(call.payload)
      }
    } catch (error) {
      if (error instanceof TelegramApiError) {
        console.error(
          `[telegram] ${call.method} failed for update ${updateId ?? 'unknown'} (HTTP ${error.errorCode ?? 'n/a'}): ${error.description}`
        )

        // A 4xx means Telegram rejected the request itself — a retry cannot
        // help, so acknowledge the update and let the log carry the failure.
        if (error.errorCode !== undefined && error.errorCode >= 400 && error.errorCode < 500) {
          return c.json({ ok: true, echoed: false, reason: 'Telegram rejected the reply' })
        }
      } else {
        console.error(`[telegram] echo failed for update ${updateId ?? 'unknown'}:`, error)
      }

      // Network errors and 5xx are worth a redelivery, so fail the webhook.
      return c.json({ ok: false, error: 'Telegram API error' }, 502)
    }

    return c.json({ ok: true })
  })

  return app
}

export const telegram = createTelegramRoutes()

export type TelegramRoutes = typeof telegram
