import { runs, tasks } from '@trigger.dev/sdk'
import { Hono } from 'hono'
import type { testAiResponseTask } from '../trigger/test-ai.js'

/**
 * Temporary, deliberately unauthenticated test route.
 * Remove this file, `src/trigger/test-ai.ts`, and the `app.route()` mount.
 */
export const test = new Hono()

const DEFAULT_PROMPT = 'Say hello and confirm the AI SDK generated this response.'

const MAX_PROMPT_LENGTH = 500

/** Covers a cold dev worker (the first run can take ~25s) without hanging forever. */
const WAIT_TIMEOUT_MS = 45_000

const POLL_INTERVAL_MS = 500

const FAILURE_STATUSES = new Set([
  'CANCELED',
  'CRASHED',
  'EXPIRED',
  'FAILED',
  'PENDING_VERSION',
  'SYSTEM_FAILURE',
  'TIMED_OUT',
])

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * `GET /api/test/ai[?prompt=...]`
 *
 * Triggers the `test-ai-response` task, waits for the run to finish, and
 * returns the text the model generated. The wait is a plain poll because
 * `triggerAndWait` only works inside a task run.
 */
test.get('/ai', async (c) => {
  const prompt = (c.req.query('prompt') ?? DEFAULT_PROMPT).trim()

  if (prompt.length === 0) {
    return c.json({ error: 'Bad Request', message: 'prompt must not be empty' }, 400)
  }

  if (prompt.length > MAX_PROMPT_LENGTH) {
    return c.json(
      {
        error: 'Bad Request',
        message: `prompt must be at most ${MAX_PROMPT_LENGTH} characters`,
      },
      400
    )
  }

  let runId: string
  try {
    // Type-only import of the task keeps the task bundle out of the Hono app.
    const handle = await tasks.trigger<typeof testAiResponseTask>('test-ai-response', { prompt })
    runId = handle.id
  } catch (error) {
    console.error('Failed to trigger the test AI task', error)
    return c.json(
      {
        error: 'Bad Gateway',
        message: error instanceof Error ? error.message : String(error),
      },
      502
    )
  }

  const deadline = Date.now() + WAIT_TIMEOUT_MS

  try {
    while (Date.now() < deadline) {
      const run = await runs.retrieve<typeof testAiResponseTask>(runId)

      if (run.status === 'COMPLETED') {
        return c.json({
          ok: true,
          runId: run.id,
          model: run.output?.model ?? null,
          text: run.output?.text ?? null,
          generatedAt: run.output?.generatedAt ?? null,
        })
      }

      if (FAILURE_STATUSES.has(run.status)) {
        return c.json(
          {
            ok: false,
            runId: run.id,
            status: run.status,
            message:
              run.error?.message ??
              (run.status === 'PENDING_VERSION'
                ? 'No Trigger.dev worker has this version yet. Start `npx trigger.dev@latest dev`.'
                : 'The Trigger.dev run did not complete'),
          },
          502
        )
      }

      await sleep(POLL_INTERVAL_MS)
    }
  } catch (error) {
    console.error('Failed to read the test AI run', error)
    return c.json(
      {
        ok: false,
        runId,
        error: 'Bad Gateway',
        message: error instanceof Error ? error.message : String(error),
      },
      502
    )
  }

  return c.json(
    {
      ok: false,
      runId,
      status: 'TIMED_OUT',
      message: `The run did not finish within ${WAIT_TIMEOUT_MS / 1000}s. Is the Trigger.dev dev worker running?`,
    },
    504
  )
})
