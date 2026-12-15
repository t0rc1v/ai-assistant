import { createHash, timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { getClerkBillingUrl } from '../clerk/account-portal.js'
import { ClerkBilling } from '../clerk/billing.js'
import type { ClerkDeviceAuthorization } from '../clerk/device-auth.js'
import { ClerkDeviceAuth } from '../clerk/device-auth.js'
import {
  getClerkOAuthConfig,
  getClerkSecretKey,
  getTelegramApiConfig,
  getTelegramWebhookSecret,
  getTriggerTelegramWebhookSecret,
  getTriggerTelegramWebhookUrl,
} from '../config.js'
import { TelegramApi } from '../telegram/api.js'
import {
  TELEGRAM_PRO_PLAN_SLUG,
  buildTelegramUpgradeMessage,
} from '../telegram/billing.js'
import {
  TELEGRAM_LINK_TASK_ID,
  buildTelegramConnectMessage,
  type TelegramLinkTaskPayload,
} from '../telegram/link.js'
import {
  planReply,
  toReplyTarget,
  type ReplyTarget,
} from '../telegram/reply.js'
import { getIncomingMessage, isRecord } from '../telegram/update.js'
import type { telegramLinkAccountTask } from '../trigger/telegram-link.js'

const TELEGRAM_SECRET_HEADER = 'x-telegram-bot-api-secret-token'

export type TelegramWebhookDeps = {
  getWebhookSecret?: () => string
  lookupClerkUserId?: (externalUserId: string) => Promise<string | null>
  hasActiveClerkPlan?: (clerkUserId: string, planSlug: string) => Promise<boolean>
  getBillingPortalUrl?: () => Promise<string> | string
  startDeviceAuthorization?: () => Promise<ClerkDeviceAuthorization>
  triggerLinkTask?: (payload: TelegramLinkTaskPayload) => Promise<unknown>
  sendReply?: (target: ReplyTarget, text: string) => Promise<void>
  forwardUpdate?: (
    update: Record<string, unknown>,
    clerkUserId: string
  ) => Promise<Response>
  now?: () => number
}

const digest = (value: string): Buffer =>
  createHash('sha256').update(value).digest()

const sameSecret = (provided: string, expected: string): boolean =>
  timingSafeEqual(digest(provided), digest(expected))

const defaultLookup = async (externalUserId: string): Promise<string | null> => {
  const { findClerkUserId } = await import('../channel-identifiers.js')
  return findClerkUserId('telegram', externalUserId)
}

const defaultHasActiveClerkPlan = async (
  clerkUserId: string,
  planSlug: string
): Promise<boolean> => {
  const billing = new ClerkBilling({ secretKey: getClerkSecretKey() })
  return billing.hasActivePlan(clerkUserId, planSlug)
}

const defaultForward = async (
  update: Record<string, unknown>,
  clerkUserId: string
): Promise<Response> =>
  fetch(getTriggerTelegramWebhookUrl(), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      [TELEGRAM_SECRET_HEADER]: getTriggerTelegramWebhookSecret(),
    },
    body: JSON.stringify({ ...update, clerkUserId }),
    signal: AbortSignal.timeout(20_000),
  })

const defaultSendReply = async (target: ReplyTarget, text: string): Promise<void> => {
  const api = new TelegramApi(getTelegramApiConfig())
  await api.sendMessage(planReply(target, text))
}

/**
 * Telegram -> Hono ingress. Telegram authenticates with
 * `TELEGRAM_WEBHOOK_SECRET`; Hono looks up the sender's Telegram ID and either
 * starts Clerk's device authorization flow for an unlinked sender, replies
 * with the hosted billing page for a linked sender without the Pro plan, or
 * forwards a linked Pro user's private-chat update to the Trigger.dev endpoint
 * with their Clerk user id attached.
 */
export const createTelegramRoutes = (deps: TelegramWebhookDeps = {}) => {
  const getWebhookSecret = deps.getWebhookSecret ?? getTelegramWebhookSecret
  const lookupClerkUserId = deps.lookupClerkUserId ?? defaultLookup
  const hasActiveClerkPlan = deps.hasActiveClerkPlan ?? defaultHasActiveClerkPlan
  const getBillingPortalUrl = deps.getBillingPortalUrl ?? getClerkBillingUrl
  const startDeviceAuthorization =
    deps.startDeviceAuthorization ??
    (async () => new ClerkDeviceAuth(getClerkOAuthConfig()).start())
  const triggerLinkTask =
    deps.triggerLinkTask ??
    (async (payload: TelegramLinkTaskPayload) => {
      // Load the Trigger SDK only when onboarding is needed so the Hono app
      // can boot (and be exercised by the Hono CLI) without the worker SDK.
      const { tasks } = await import('@trigger.dev/sdk')
      return tasks.trigger<typeof telegramLinkAccountTask>(
        TELEGRAM_LINK_TASK_ID,
        payload
      )
    })
  const sendReply = deps.sendReply ?? defaultSendReply
  const forwardUpdate = deps.forwardUpdate ?? defaultForward
  const now = deps.now ?? Date.now

  const routes = new Hono()

  routes.post('/webhook', async (c) => {
    const provided = c.req.header(TELEGRAM_SECRET_HEADER)
    if (!provided || !sameSecret(provided, getWebhookSecret())) {
      return c.json({ error: 'Unauthorized' }, 401)
    }

    let update: unknown
    try {
      update = await c.req.json()
    } catch {
      return c.json({ error: 'Bad Request' }, 400)
    }

    if (!isRecord(update) || typeof update.update_id !== 'number') {
      return c.json({ error: 'Bad Request' }, 400)
    }

    const message = getIncomingMessage(update)
    // Telegram sends more than messages, and groups/channels must never reach
    // the agent. Acknowledge these so Telegram does not retry them.
    if (
      message === null ||
      message.chat.type !== 'private' ||
      message.from === undefined ||
      message.from.is_bot
    ) {
      return c.json({ ok: true, ignored: true })
    }

    const telegramUserId = String(message.from.id)
    const clerkUserId = await lookupClerkUserId(telegramUserId)

    if (clerkUserId !== null) {
      let isPro: boolean
      try {
        isPro = await hasActiveClerkPlan(clerkUserId, TELEGRAM_PRO_PLAN_SLUG)
      } catch (error) {
        console.error(
          "[telegram] Could not verify the linked user's Clerk billing plan:",
          error
        )
        return c.json({ error: 'Bad Gateway' }, 502)
      }

      if (!isPro) {
        await sendReply(
          toReplyTarget(message),
          buildTelegramUpgradeMessage(await getBillingPortalUrl())
        )
        return c.json({ ok: true })
      }

      const response = await forwardUpdate(update, clerkUserId)
      if (!response.ok) {
        console.error(
          `[telegram] Trigger.dev webhook rejected a forwarded update (HTTP ${response.status})`
        )
        return c.json({ error: 'Bad Gateway' }, 502)
      }
      return c.json({ ok: true })
    }

    const authorization = await startDeviceAuthorization()
    const expiresAt = new Date(now() + authorization.expiresIn * 1000).toISOString()

    await triggerLinkTask({
      telegramUserId,
      telegramChatId: message.chat.id,
      replyToMessageId: message.message_id,
      deviceCode: authorization.deviceCode,
      intervalSeconds: authorization.interval,
      expiresAt,
    })

    await sendReply(
      toReplyTarget(message),
      buildTelegramConnectMessage({
        userCode: authorization.userCode,
        verificationUri: authorization.verificationUri,
        ...(authorization.verificationUriComplete === undefined
          ? {}
          : { verificationUriComplete: authorization.verificationUriComplete }),
        expiresIn: authorization.expiresIn,
      })
    )

    return c.json({ ok: true })
  })

  return routes
}

export const telegramWebhookRoutes = createTelegramRoutes()
