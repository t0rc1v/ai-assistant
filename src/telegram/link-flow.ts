import {
  ClerkDeviceAuthError,
  type ClerkDevicePollResult,
} from '../clerk/device-auth.js'
import type { TelegramLinkTaskPayload } from './link.js'
import { TELEGRAM_LINKED_REPLY } from './link.js'
import type { ReplyTarget } from './reply.js'

export type TelegramLinkOutcome =
  | { status: 'linked'; clerkUserId: string }
  | { status: 'denied' }
  | { status: 'expired' }

export type TelegramLinkDeps = {
  auth: {
    poll: (deviceCode: string) => Promise<ClerkDevicePollResult>
    userInfo: (accessToken: string) => Promise<string>
  }
  link: (input: {
    platform: 'telegram'
    externalUserId: string
    clerkUserId: string
  }) => Promise<void>
  notify?: (target: ReplyTarget, text: string) => Promise<void>
  wait: (seconds: number) => Promise<void>
  now?: () => number
  onTransientError?: (error: unknown) => void
}

const POST_APPROVAL_ATTEMPTS = 5

const retryable = (error: unknown): boolean =>
  !(error instanceof ClerkDeviceAuthError) || error.retryable

const withRetries = async <T>(
  operation: () => Promise<T>,
  wait: (seconds: number) => Promise<void>
): Promise<T> => {
  let lastError: unknown

  for (let attempt = 1; attempt <= POST_APPROVAL_ATTEMPTS; attempt += 1) {
    try {
      return await operation()
    } catch (error) {
      lastError = error
      if (!retryable(error) || attempt === POST_APPROVAL_ATTEMPTS) break
      await wait(Math.min(30, 2 ** attempt))
    }
  }

  throw lastError
}

/**
 * Poll Clerk's device token endpoint until the user approves, denies, or the
 * code expires. Once approved, resolve the Clerk user and save the channel
 * link. Post-approval work retries inside the run because a device code can be
 * exchanged only once.
 */
export const runTelegramLink = async (
  payload: TelegramLinkTaskPayload,
  deps: TelegramLinkDeps
): Promise<TelegramLinkOutcome> => {
  const now = deps.now ?? Date.now
  const expiresAt = Date.parse(payload.expiresAt)
  if (!Number.isFinite(expiresAt)) {
    throw new Error('The Telegram link task received an invalid expiry time')
  }

  let interval = Math.max(1, Math.ceil(payload.intervalSeconds))

  while (now() < expiresAt) {
    const remainingSeconds = Math.max(1, Math.ceil((expiresAt - now()) / 1000))
    await deps.wait(Math.min(interval, remainingSeconds))
    if (now() >= expiresAt) break

    let result: ClerkDevicePollResult
    try {
      result = await deps.auth.poll(payload.deviceCode)
    } catch (error) {
      if (!retryable(error)) throw error
      deps.onTransientError?.(error)
      continue
    }

    if (result.status === 'pending') continue
    if (result.status === 'slow_down') {
      interval += 5
      continue
    }
    if (result.status === 'denied') return { status: 'denied' }
    if (result.status === 'expired') return { status: 'expired' }

    const clerkUserId = await withRetries(
      () => deps.auth.userInfo(result.accessToken),
      deps.wait
    )

    await withRetries(
      () =>
        deps.link({
          platform: 'telegram',
          externalUserId: payload.telegramUserId,
          clerkUserId,
        }),
      deps.wait
    )

    if (deps.notify) {
      try {
        await deps.notify(
          {
            chatId: payload.telegramChatId,
            replyToMessageId: payload.replyToMessageId,
          },
          TELEGRAM_LINKED_REPLY
        )
      } catch (error) {
        deps.onTransientError?.(error)
      }
    }

    return { status: 'linked', clerkUserId }
  }

  return { status: 'expired' }
}
