import {
  AbortTaskRunError,
  logger,
  schemaTask,
  wait,
} from '@trigger.dev/sdk'
import { linkChannelIdentifier } from '../channel-identifiers.js'
import { ClerkDeviceAuth, ClerkDeviceAuthError } from '../clerk/device-auth.js'
import { getClerkOAuthConfig, getTelegramApiConfig } from '../config.js'
import {
  TELEGRAM_LINK_TASK_ID,
  telegramLinkTaskPayloadSchema,
} from '../telegram/link.js'
import { runTelegramLink } from '../telegram/link-flow.js'
import { TelegramApi } from '../telegram/api.js'
import { planReply } from '../telegram/reply.js'

/**
 * Waits for a Telegram user to approve a Clerk device authorization request,
 * then records Telegram user -> Clerk user in `channel_identifiers`.
 *
 * The device code expires after ten minutes and can be exchanged only once.
 * Polling uses durable waits, so the run is suspended between checks instead
 * of occupying a worker for the whole approval window.
 */
export const telegramLinkAccountTask = schemaTask({
  id: TELEGRAM_LINK_TASK_ID,
  schema: telegramLinkTaskPayloadSchema,
  maxDuration: 900,
  retry: {
    maxAttempts: 3,
    factor: 2,
    minTimeoutInMs: 1_000,
    maxTimeoutInMs: 10_000,
    randomize: true,
  },
  run: async (payload) => {
    const auth = new ClerkDeviceAuth(getClerkOAuthConfig())
    const api = new TelegramApi(getTelegramApiConfig())

    try {
      const outcome = await runTelegramLink(payload, {
        auth,
        link: ({ platform, externalUserId, clerkUserId }) =>
          linkChannelIdentifier(platform, externalUserId, clerkUserId),
        wait: async (seconds) => {
          await wait.for({ seconds })
        },
        notify: async (target, text) => {
          await api.sendMessage(planReply(target, text))
        },
        onTransientError: (error) => {
          logger.warn('Retrying a temporary Telegram link error', {
            telegramUserId: payload.telegramUserId,
            error: error instanceof Error ? error.message : String(error),
          })
        },
      })

      if (outcome.status === 'linked') {
        logger.info('Linked a Telegram user to a Clerk account', {
          telegramUserId: payload.telegramUserId,
          clerkUserId: outcome.clerkUserId,
        })
      } else {
        logger.info('Telegram account link did not complete', {
          telegramUserId: payload.telegramUserId,
          status: outcome.status,
        })
      }

      return outcome
    } catch (error) {
      if (error instanceof ClerkDeviceAuthError && !error.retryable) {
        throw new AbortTaskRunError(error.message)
      }
      throw error
    }
  },
})
