import { z } from 'zod'

export const TELEGRAM_LINK_TASK_ID = 'telegram-link-account'

export const telegramLinkTaskPayloadSchema = z.object({
  telegramUserId: z.string().min(1),
  telegramChatId: z.number().int(),
  replyToMessageId: z.number().int(),
  deviceCode: z.string().min(1),
  intervalSeconds: z.number().positive(),
  expiresAt: z.string().min(1),
})

export type TelegramLinkTaskPayload = z.infer<typeof telegramLinkTaskPayloadSchema>

export type TelegramConnectPrompt = {
  userCode: string
  verificationUri: string
  verificationUriComplete?: string
  expiresIn: number
}

export const TELEGRAM_LINKED_REPLY =
  'Your account is connected. Send me a message and I will help.'

/** The onboarding reply sent when a private-chat sender is not linked yet. */
export const buildTelegramConnectMessage = (prompt: TelegramConnectPrompt): string => {
  const minutes = Math.max(1, Math.round(prompt.expiresIn / 60))
  const lines = [
    'Connect your account to use this assistant.',
    '',
    `Open: ${prompt.verificationUri}`,
    `Code: ${prompt.userCode}`,
  ]

  if (prompt.verificationUriComplete) {
    lines.push(`Direct link: ${prompt.verificationUriComplete}`)
  }

  lines.push(
    '',
    `Sign in with Google and approve the request. The code expires in ${minutes} minutes.`
  )

  return lines.join('\n')
}
