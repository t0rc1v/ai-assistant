import { webhook, webhooks } from '@trigger.dev/sdk'
import { chat } from '@trigger.dev/sdk/ai'
import { getTelegramApiConfig } from '../config.js'
import { daytonaWorkspace, type DaytonaWorkspace } from '../daytona/workspace.js'
import {
  TelegramApi,
  TelegramApiError,
  type SendDocumentPayload,
} from '../telegram/api.js'
import {
  TELEGRAM_MAX_DOWNLOAD_BYTES,
  TELEGRAM_MAX_UPLOAD_BYTES,
  parseTelegramFileUrl,
  sanitizeFilename,
} from '../telegram/files.js'
import { toInboundChannelMessage } from '../telegram/inbound.js'
import {
  planTelegramOutbound,
  telegramOutboundFiles,
} from '../telegram/outbound.js'
import {
  FALLBACK_REPLY,
  NO_TEXT_REPLY,
  planReply,
  replyParametersFor,
  toReplyTarget,
  type ReplyTarget,
} from '../telegram/reply.js'
import type { TelegramMessage, TelegramWebhookEvent } from '../telegram/types.js'
import { getIncomingMessage } from '../telegram/update.js'

/** The hosted endpoint Hono forwards linked private-chat updates to. */
export const TELEGRAM_ENDPOINT_ID = 'telegram'

/** The chat-surface connector the agent lists in `channels`. */
export const TELEGRAM_CHANNEL_ID = 'telegram-chat'

/**
 * The durable session (and so transcript and sandbox) key: one conversation per
 * linked Clerk user. The fallback to the Telegram chat id keeps direct
 * deliveries working while the worker is deployed before Telegram is switched
 * to the Hono ingress; `TELEGRAM_REQUIRE_CLERK_ID=false` is only for that
 * cutover window.
 */
export const TELEGRAM_SESSION_KEY =
  'telegram:{event.clerkUserId || event.message.chat.id}'

const requireClerkId = process.env.TELEGRAM_REQUIRE_CLERK_ID !== 'false'

const linkedUserFilter = requireClerkId ? ['event.clerkUserId != null'] : []

const ATTACHMENT_FIELDS = [
  'document',
  'photo',
  'audio',
  'voice',
  'video',
  'video_note',
  'animation',
] as const

const hasText = ['event.message.text != null', 'event.message.caption != null']

const hasAttachment = ATTACHMENT_FIELDS.map((field) => `event.message.${field} != null`)

/** Updates that carry something the model can answer: text, a caption, or a file. */
export const TEXT_UPDATE_FILTER = [
  ...linkedUserFilter,
  "event.message.chat.type == 'private'",
  `(${[...hasText, ...hasAttachment].join(' || ')})`,
].join(' && ')

/**
 * The complement: a private-chat message with no text and no downloadable
 * file (a sticker, contact card, poll, ...). Its subscriber sends a notice
 * instead of spending a model call on nothing. Groups also deliver service
 * messages (joins, pins) that carry no text, and those must stay silent.
 */
export const NO_TEXT_UPDATE_FILTER = [
  ...linkedUserFilter,
  "event.message.chat.type == 'private'",
  'event.message.text == null',
  'event.message.caption == null',
  ...ATTACHMENT_FIELDS.map((field) => `event.message.${field} == null`),
].join(' && ')

/**
 * The Trigger.dev webhook endpoint behind the Hono Telegram ingress.
 *
 * Hono authenticates every forwarded delivery with the endpoint's signing
 * secret in `X-Telegram-Bot-Api-Secret-Token`; the endpoint compares it with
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
        'Telegram registers webhooks through the Bot API, not a dashboard: call setWebhook with the Hono app URL ending in /telegram/webhook, not this endpoint URL.',
        'Run `pnpm telegram:webhook set <hono webhook url>` with TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET in the environment.',
        'The Hono route verifies that header, rejects groups and unlinked senders, and forwards linked private updates here with the Clerk user id attached.',
        "Hono authenticates to this endpoint with the endpoint's signing secret; keep it equal to Hono's TRIGGER_TELEGRAM_WEBHOOK_SECRET and set the endpoint URL as Hono's TRIGGER_TELEGRAM_WEBHOOK_URL.",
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

export type TelegramChannelDeps = {
  getApi?: () => TelegramApi
  workspace?: DaytonaWorkspace
}

/**
 * Build the Telegram channel connector. Tests can inject a fake Bot API and a
 * fake sandbox workspace; the production connector uses the real ones.
 */
export const createTelegramChatChannel = (
  deps: TelegramChannelDeps = {}
) => {
  const getApi = deps.getApi ?? (() => new TelegramApi(getTelegramApiConfig()))
  const workspace = deps.workspace ?? daytonaWorkspace

  return chat.channels.custom({
    id: TELEGRAM_CHANNEL_ID,
    endpoint: telegramEndpoint,
    key: TELEGRAM_SESSION_KEY,
    filter: TEXT_UPDATE_FILTER,
    inbound: (event) => toInboundChannelMessage(event),
    // From the first channel turn on, the session remembers the chat it answers
    // into, so a turn no delivery started still posts its reply here.
    bind: (event) => {
      const message = getIncomingMessage(event)
      return message === null ? null : toReplyTarget(message)
    },
    outbound: (reply) => planTelegramOutbound(reply),
    /**
     * Files the user uploads arrive as synthetic Telegram file URLs on the
     * message's file parts. Fetch them with the bot token and stage them in
     * the Clerk-scoped sandbox workspace so the agent's tools can work on them.
     */
    download: async (url) => {
      const reference = parseTelegramFileUrl(url)
      if (reference === null) return null

      const api = getApi()
      const file = await api.getFile(reference.fileId)
      if (
        file.file_size !== undefined &&
        file.file_size > TELEGRAM_MAX_DOWNLOAD_BYTES
      ) {
        throw new TelegramApiError(
          'getFile',
          'file is too large to download (over 20 MB)'
        )
      }
      if (!file.file_path) {
        throw new TelegramApiError('getFile', 'file path is missing')
      }

      const data = await api.downloadFile(file.file_path)
      if (data.byteLength > TELEGRAM_MAX_DOWNLOAD_BYTES) {
        throw new TelegramApiError(
          'downloadFile',
          'file is too large to download (over 20 MB)'
        )
      }

      const mediaType = reference.mimeType ?? 'application/octet-stream'
      const filename = sanitizeFilename(
        reference.fileName ?? file.file_path.split('/').pop() ?? 'file'
      )
      // The synthetic file URL carries the Clerk-scoped workspace id, not the
      // Telegram chat id. Never fall back to the session handle: that would
      // stage the upload in a different (or legacy shared) sandbox.
      const chatId = reference.chatId

      if (chatId !== undefined) {
        try {
          await workspace.stageUpload(chatId, filename, data)
        } catch (error) {
          // The model can still read the bytes directly even if staging failed.
          console.error(
            `[telegram:download] could not stage ${filename} in the sandbox: ${
              error instanceof Error ? error.message : String(error)
            }`
          )
        }
      }

      return { data, mediaType }
    },
    send: async (message, ctx) => {
      // Prefer the current delivery's chat. A session is scoped to a Clerk
      // user, which can have more than one linked Telegram chat; a stale bound
      // handle must not route a reply into a different chat.
      const target = ctx.event
        ? toReplyTarget(messageOf(ctx.event))
        : ctx.handle ?? null
      if (target === null) {
        throw new Error('No Telegram chat to reply into')
      }

      const api = getApi()
      const files = telegramOutboundFiles(message)
      const text = typeof message.text === 'string' ? message.text : ''
      let lastRef: string | undefined
      let quoted = false

      if (text.trim().length > 0) {
        const sent = await api.sendMessage(planReply(target, text))
        if (typeof sent?.message_id === 'number') lastRef = String(sent.message_id)
        quoted = true
      }

      for (const file of files) {
        const data = await workspace.downloadArtifact(file.sandboxId, file.path)
        if (data.byteLength > TELEGRAM_MAX_UPLOAD_BYTES) {
          throw new Error(
            `File ${file.filename} is ${data.byteLength} bytes, over Telegram's 50 MB upload limit`
          )
        }

        const payload: SendDocumentPayload = {
          chat_id: target.chatId,
          document: {
            data,
            filename: file.filename,
            mimeType: file.mimeType,
          },
          ...(quoted ? {} : replyParametersFor(target)),
        }
        const sent = await api.sendDocument(payload)
        if (typeof sent?.message_id === 'number') lastRef = String(sent.message_id)
        quoted = true
      }

      return lastRef === undefined ? {} : { ref: lastRef }
    },
    errorMessage: FALLBACK_REPLY,
  })
}

/**
 * The Telegram chat surface for the assistant.
 *
 * Each text or file message becomes a turn of the agent it is listed on: the
 * update is routed to the session its `key` names, `inbound` maps it to the
 * turn's user message, and the agent's reply (with any files it queued) is
 * posted back by `send`. Nothing is answered from here — the agent (and its
 * transcript) owns the conversation.
 */
export const telegramChatChannel = createTelegramChatChannel()

/**
 * The second subscriber on the same endpoint: a private chat's message with no
 * text and no file gets a short notice instead of a model call, and is not
 * routed to the agent's session.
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
