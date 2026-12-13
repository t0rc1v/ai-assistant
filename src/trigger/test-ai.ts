import { createGateway } from '@ai-sdk/gateway'
import { logger, task } from '@trigger.dev/sdk'
import { generateText } from 'ai'
import { getAiConfig } from '../config.js'

/**
 * Temporary smoke-test task, added for `GET /api/test/ai`.
 * Remove this file together with `src/routes/test.ts`.
 */
export type TestAiPayload = {
  prompt: string
}

export type TestAiOutput = {
  text: string
  model: string
  generatedAt: string
}

const INSTRUCTIONS = [
  'You are generating a smoke-test response for a temporary API endpoint.',
  'Answer the prompt directly in plain text, in one or two short sentences.',
].join(' ')

/** Keep the test cheap: the route caps the prompt, this caps the reply. */
const MAX_OUTPUT_TOKENS = 200

/** Fail the run before the route stops waiting for it. */
const REQUEST_TIMEOUT_MS = 20_000

/**
 * The model slug is a plain `provider/model` string, so the AI SDK routes the
 * request through the AI Gateway, exactly like the Telegram reply generator.
 */
export const testAiResponseTask = task({
  id: 'test-ai-response',
  maxDuration: 60,
  // A test endpoint should surface the failure instead of sitting through retries.
  retry: { maxAttempts: 1 },
  run: async (payload: TestAiPayload): Promise<TestAiOutput> => {
    const { apiKey, model: modelId } = getAiConfig()
    const gateway = createGateway({ apiKey })
    const prompt = payload.prompt.trim()

    logger.info('Generating a test AI response', { model: modelId, promptLength: prompt.length })

    const { text } = await generateText({
      model: gateway(modelId),
      instructions: INSTRUCTIONS,
      prompt,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      timeout: REQUEST_TIMEOUT_MS,
    })

    return {
      text: text.trim(),
      model: modelId,
      generatedAt: new Date().toISOString(),
    }
  },
})
