import { webhook, webhooks } from '@trigger.dev/sdk'
import { chat } from '@trigger.dev/sdk/ai'
import { getTelegramApiConfig } from '../config.js'
import { TelegramApi } from '../telegram/api.js'
import {
  FALLBACK_REPLY,
  NO_TEXT_REPLY,
  getMessageText,
  planReply,
  toReplyTarget,
  type ReplyTarget,
} from '../telegram/reply.js'
import type { TelegramMessage, TelegramWebhookEvent } from '../telegram/types.js'
import { getIncomingMessage } from '../telegram/update.js'

/** The endpoint registered with the Bot API; its URL is what Telegram POSTs to. */
export const TELEGRAM_ENDPOINT_ID = 'telegram'

/** The chat-surface connector the agent lists in `channels`. */
export const TELEGRAM_CHANNEL_ID = 'telegram-chat'

/**
 * The durable session (and so transcript) key: one conversation per Telegram
 * chat. Private chats key on the user id, groups and channels on their chat id.
 */
export const TELEGRAM_SESSION_KEY = 'telegram:{event.message.chat.id}'

/** Updates that carry text the model can answer: a message text or a media caption. */
export const TEXT_UPDATE_FILTER = 'event.message.text != null || event.message.caption != null'

/**
 * The complement: a message that has no text to answer (a photo or voice note
 * without a caption, a sticker, ...). Its subscriber sends a notice instead of
 * spending a model call on nothing. Private chats only: groups also deliver
 * service messages (joins, pins) that carry no text, and those must stay silent.
 */
export const NO_TEXT_UPDATE_FILTER =
  "event.message.chat.id != null && event.message.chat.type == 'private' && event.message.text == null && event.message.caption == null"

/**
 * Telegram's webhook, hosted by Trigger.dev.
 *
 * Telegram authenticates every delivery with the secret token it was registered
 * with, sent as `X-Telegram-Bot-Api-Secret-Token`; the endpoint compares it with
 * the signing secret set on the endpoint, so a request without the right token
 * never reaches a subscriber. `update_id` is Telegram's own event id, which makes
 * its redeliveries deduplicate instead of running twice.
 */
export const telegramEndpoint = webhooks.endpoint.define({
  id: TELEGRAM_ENDPOINT_ID,
  description: 'Telegram Bot API updates for the assistant bot',
  source: webhooks.custom<TelegramWebhookEvent>(
    {
      scheme: 'shared-secret',
      placement: 'header',
      fieldName: 'x-telegram-bot-api-secret-token',
      idempotencyField: { from: 'body', name: 'update_id' },
    },
    {
      setupPrompt: [
        "Telegram registers webhooks through the Bot API, not a dashboard: call setWebhook with this endpoint's Webhook URL.",
        'Run `pnpm telegram:webhook set <webhook url>` with TELEGRAM_BOT_TOKEN and TRIGGER_TELEGRAM_WEBHOOK_SECRET in the environment.',
        "The endpoint's signing secret is stored as TRIGGER_TELEGRAM_WEBHOOK_SECRET: Telegram sends it back in the X-Telegram-Bot-Api-Secret-Token header on every delivery, so the two must be the same value.",
        'Telegram only delivers to HTTPS URLs on port 443, 80, 88 or 8443.',
      ].join(' '),
    }
  ),
})

/** The message an update carries, or a clear failure when it carries none. */
const messageOf = (event: TelegramWebhookEvent): TelegramMessage => {
  const message = getIncomingMessage(event)
  if (message === null) {
    throw new Error('A Telegram update without a message cannot be answered')
  }
  return message
}

/** Post to a Telegram chat through the Bot API. */
export const sendTelegramMessage = async (
  target: ReplyTarget,
  text: string
): Promise<void> => {
  const api = new TelegramApi(getTelegramApiConfig())
  await api.sendMessage(planReply(target, text))
}

/**
 * The Telegram chat surface for the assistant.
 *
 * Each text message becomes a turn of the agent it is listed on: the update is
 * routed to the session its `key` names, `inbound` maps it to the turn's user
 * message, and the agent's reply is posted back by `send`. Nothing is answered
 * from here — the agent (and its transcript) owns the conversation.
 */
export const telegramChatChannel = chat.channels.custom({
  id: TELEGRAM_CHANNEL_ID,
  endpoint: telegramEndpoint,
  key: TELEGRAM_SESSION_KEY,
  filter: TEXT_UPDATE_FILTER,
  // An update with nothing to say maps to an empty message, which runs no turn.
  inbound: (event) => {
    const message = getIncomingMessage(event)
    return message === null ? '' : getMessageText(message)
  },
  // From the first channel turn on, the session remembers the chat it answers
  // into, so a turn no delivery started still posts its reply here.
  bind: (event) => {
    const message = getIncomingMessage(event)
    return message === null ? null : toReplyTarget(message)
  },
  send: async (message, ctx) => {
    const target = ctx.handle ?? (ctx.event ? toReplyTarget(messageOf(ctx.event)) : null)
    if (target === null) {
      throw new Error('No Telegram chat to reply into')
    }

    await sendTelegramMessage(target, message.text)
    return {}
  },
  errorMessage: FALLBACK_REPLY,
})

/**
 * The second subscriber on the same endpoint: a private chat's message with no
 * text gets a short notice instead of a model call, and is not routed to the
 * agent's session.
 */
export const telegramNoTextReply = webhook({
  id: 'telegram-no-text',
  endpoint: telegramEndpoint,
  filter: NO_TEXT_UPDATE_FILTER,
  onEvent: async ({ event }) => {
    const message = getIncomingMessage(event)
    if (message === null) return

    await sendTelegramMessage(toReplyTarget(message), NO_TEXT_REPLY)
  },
})
