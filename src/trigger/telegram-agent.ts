import { createGateway } from '@ai-sdk/gateway'
import { chat, defaultStorage } from '@trigger.dev/sdk/ai'
import { getAiConfig } from '../config.js'
import { telegramChatChannel } from './telegram.js'

/**
 * Telegram renders replies as plain text, so the model must not emit Markdown
 * it cannot display, and a chat reply should stay short.
 */
const INSTRUCTIONS = [
  'You are a helpful assistant answering messages in a Telegram chat.',
  'You keep the whole conversation in mind: use what was said earlier when it helps.',
  'Answer in the language the user writes in.',
  'Be concise and conversational: a few sentences, at most around 150 words.',
  'Reply with plain text only: no Markdown, no bullet lists, no code fences.',
].join(' ')

/** ~600 English words, well under the 4096 characters Telegram accepts. */
const MAX_OUTPUT_TOKENS = 800

/**
 * A model request that hangs would hold the turn until the run's `maxDuration`,
 * so fail the turn instead and let the channel post its error line.
 */
const REQUEST_TIMEOUT_MS = 60_000

/**
 * The assistant behind the Telegram bot.
 *
 * Every message is a turn of one long-lived, durable conversation per Telegram
 * chat (see `telegramChatChannel`). Memory across those turns comes from the
 * transcript storage: `defaultStorage` keeps the conversation as a snapshot in
 * Trigger.dev's object storage, keyed by the session's chat id, and the runtime
 * reads it back whenever a new run boots — no database of our own and no
 * message history in the webhook payload.
 */
export const telegramAgent = chat.agent({
  id: 'telegram-bot',
  system: INSTRUCTIONS,
  channels: [telegramChatChannel],
  storage: defaultStorage,
  run: async ({ messages, signal, streamText }) => {
    // Resolved per turn so a missing key fails the turn (and reports it) rather
    // than the worker's boot. The slug is a `provider/model` string, so the AI
    // SDK routes the call through the AI Gateway and `AI_MODEL` is config only.
    const { apiKey, model } = getAiConfig()
    const gateway = createGateway({ apiKey })

    return streamText({
      model: gateway(model),
      messages,
      abortSignal: signal,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      timeout: REQUEST_TIMEOUT_MS,
    })
  },
})
