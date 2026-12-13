import { createGateway } from '@ai-sdk/gateway'
import { generateText } from 'ai'
import { getAiConfig, type AiConfig } from '../config.js'

/** Answers one incoming message with model-generated text. */
export type ReplyGenerator = (text: string) => Promise<string>

/**
 * Telegram renders replies as plain text, so the model must not emit Markdown
 * it cannot display, and a chat reply should stay short.
 */
const INSTRUCTIONS = [
  'You are a helpful assistant answering messages in a Telegram chat.',
  'Answer in the language the user writes in.',
  'Be concise and conversational: a few sentences, at most around 150 words.',
  'Reply with plain text only: no Markdown, no bullet lists, no code fences.',
].join(' ')

/** ~600 English words, well under the 4096 characters Telegram accepts. */
const MAX_OUTPUT_TOKENS = 800

/** Fail before Telegram gives up on the webhook (it retries after ~60s). */
const REQUEST_TIMEOUT_MS = 30_000

/**
 * Build the reply generator used by the webhook.
 *
 * The model slug is a plain `provider/model` string, so the AI SDK routes the
 * request through the AI Gateway; swapping models is configuration only.
 */
export const createReplyGenerator = (config: AiConfig = getAiConfig()): ReplyGenerator => {
  const gateway = createGateway({ apiKey: config.apiKey })
  const model = gateway(config.model)

  return async (text) => {
    const { text: reply } = await generateText({
      model,
      instructions: INSTRUCTIONS,
      prompt: text,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      timeout: REQUEST_TIMEOUT_MS,
    })

    return reply.trim()
  }
}
