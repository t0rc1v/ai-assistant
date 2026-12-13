import { timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { Context } from 'hono'
import { createReplyGenerator, type ReplyGenerator } from '../ai/reply.js'
import { getTelegramApiConfig, getTelegramWebhookSecret } from '../config.js'
import { TelegramApi, TelegramApiError, type MessageSender } from '../telegram/api.js'
import {
  FALLBACK_REPLY,
  NO_TEXT_REPLY,
  getMessageText,
  planReply,
} from '../telegram/reply.js'
import { getIncomingMessage, isRecord } from '../telegram/update.js'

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

/**
 * The text to send back, and whether a model generated it. A failed generation
 * still produces a message so the chat is never answered with silence.
 */
type ComposedReply =
  | { text: string; generated: true }
  | { text: string; generated: false; reason: 'message has no text' | 'AI reply failed' }

export type TelegramRoutesDeps = {
  /** Overrides `TELEGRAM_WEBHOOK_SECRET`; used by tests. */
  secret?: string
  /** Overrides the real Bot API client; used by tests. */
  sender?: MessageSender
  /** Overrides the AI Gateway reply generator; used by tests. */
  generateReply?: ReplyGenerator
}

export const createTelegramRoutes = (deps: TelegramRoutesDeps = {}) => {
  const app = new Hono()

  // Resolved lazily and cached: the app must start, and every other route must
  // work, on a deployment that has not configured the bot.
  let sender = deps.sender
  const getSender = (): MessageSender => {
    sender ??= new TelegramApi(getTelegramApiConfig())
    return sender
  }

  let generateReply = deps.generateReply
  const getReplyGenerator = (): ReplyGenerator => {
    generateReply ??= createReplyGenerator()
    return generateReply
  }

  const composeReply = async (
    generator: ReplyGenerator,
    messageText: string,
    updateId: number | undefined
  ): Promise<ComposedReply> => {
    if (messageText.length === 0) {
      return { text: NO_TEXT_REPLY, generated: false, reason: 'message has no text' }
    }

    try {
      const text = (await generator(messageText)).trim()
      if (text.length > 0) return { text, generated: true }

      console.error(`[telegram] AI reply was empty for update ${updateId ?? 'unknown'}`)
    } catch (error) {
      console.error(`[telegram] AI reply failed for update ${updateId ?? 'unknown'}:`, error)
    }

    return { text: FALLBACK_REPLY, generated: false, reason: 'AI reply failed' }
  }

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

    const message = getIncomingMessage(body)
    if (message === null) {
      return c.json({ ok: true, replied: false, reason: 'update carries no message' })
    }

    let replyGenerator: ReplyGenerator
    let telegramSender: MessageSender
    try {
      replyGenerator = getReplyGenerator()
      // Resolve both before generating, so a bad configuration fails here
      // instead of after model tokens have been spent.
      telegramSender = getSender()
    } catch (error) {
      return configurationError(c, error)
    }

    const updateId = typeof body.update_id === 'number' ? body.update_id : undefined
    const composed = await composeReply(replyGenerator, getMessageText(message), updateId)
    const call = planReply(message, composed.text)

    try {
      await telegramSender.sendMessage(call)
    } catch (error) {
      if (error instanceof TelegramApiError) {
        console.error(
          `[telegram] sendMessage failed for update ${updateId ?? 'unknown'} (HTTP ${error.errorCode ?? 'n/a'}): ${error.description}`
        )

        // A 4xx means Telegram rejected the request itself — a retry cannot
        // help, so acknowledge the update and let the log carry the failure.
        if (error.errorCode !== undefined && error.errorCode >= 400 && error.errorCode < 500) {
          return c.json({ ok: true, replied: false, reason: 'Telegram rejected the reply' })
        }
      } else {
        console.error(`[telegram] reply failed for update ${updateId ?? 'unknown'}:`, error)
      }

      // Network errors and 5xx are worth a redelivery, so fail the webhook.
      return c.json({ ok: false, error: 'Telegram API error' }, 502)
    }

    if (!composed.generated) {
      return c.json({ ok: true, replied: false, reason: composed.reason })
    }

    return c.json({ ok: true, replied: true })
  })

  return app
}

export const telegram = createTelegramRoutes()

export type TelegramRoutes = typeof telegram
