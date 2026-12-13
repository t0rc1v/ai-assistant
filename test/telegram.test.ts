import assert from 'node:assert/strict'
import test from 'node:test'
import type { Hono } from 'hono'
import type { ReplyGenerator } from '../src/ai/reply.js'
import { TelegramApiError, type MessageSender } from '../src/telegram/api.js'
import type { SendMessagePayload } from '../src/telegram/api.js'
import { FALLBACK_REPLY, NO_TEXT_REPLY } from '../src/telegram/reply.js'
import { createTelegramRoutes, TELEGRAM_SECRET_HEADER } from '../src/routes/telegram.js'

const SECRET = 'test_webhook_secret'

const createFakeSender = (fail?: (payload: SendMessagePayload) => Error | undefined) => {
  const calls: SendMessagePayload[] = []

  const sender: MessageSender = {
    async sendMessage(payload) {
      calls.push(payload)
      const error = fail?.(payload)
      if (error) throw error
    },
  }

  return { sender, calls }
}

/** Records the prompts the route sends to the model and replies with `reply`. */
const createFakeGenerator = (
  reply: string | (() => string) = 'Hello from the model.'
): { generateReply: ReplyGenerator; prompts: string[] } => {
  const prompts: string[] = []

  const generateReply: ReplyGenerator = async (text) => {
    prompts.push(text)
    return typeof reply === 'function' ? reply() : reply
  }

  return { generateReply, prompts }
}

const createApp = (
  sender: MessageSender,
  generateReply: ReplyGenerator,
  secret: string | undefined = SECRET
): Hono => createTelegramRoutes({ sender, generateReply, secret })

/** `secret: null` sends no header at all; omitting it uses the valid secret. */
const post = async (app: Hono, body: unknown, secret: string | null = SECRET): Promise<Response> =>
  app.request('/webhook', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(secret === null ? {} : { [TELEGRAM_SECRET_HEADER]: secret }),
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })

const textUpdate = (text: string, messageId = 42) => ({
  update_id: 1000,
  message: {
    message_id: messageId,
    date: 1_735_689_600,
    chat: { id: 7, type: 'private' },
    from: { id: 7, is_bot: false, first_name: 'Test', username: 'test' },
    text,
  },
})

test('answers a text message with the generated reply, quoting the original', async () => {
  const { sender, calls } = createFakeSender()
  const { generateReply, prompts } = createFakeGenerator('Sure — 42.')

  const res = await post(createApp(sender, generateReply), textUpdate('hello <b>world</b>'))

  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true, replied: true })
  assert.deepEqual(prompts, ['hello <b>world</b>'])
  assert.equal(calls.length, 1)

  const payload = calls[0]!
  assert.equal(payload.chat_id, 7)
  assert.equal(payload.text, 'Sure — 42.')
  assert.equal(payload.link_preview_options?.is_disabled, true)
  assert.deepEqual(payload.reply_parameters, {
    message_id: 42,
    allow_sending_without_reply: true,
  })
})

test('answers a media caption with a generated reply', async () => {
  const { sender, calls } = createFakeSender()
  const { generateReply, prompts } = createFakeGenerator('That looks like a cat.')

  const res = await post(createApp(sender, generateReply), {
    update_id: 7,
    message: {
      message_id: 12,
      date: 1_735_689_600,
      chat: { id: 7, type: 'private' },
      caption: 'look at this',
      photo: [{ file_id: 'abc', file_unique_id: 'def', width: 90, height: 90 }],
    },
  })

  assert.equal(res.status, 200)
  assert.deepEqual(prompts, ['look at this'])
  assert.equal(calls[0]?.text, 'That looks like a cat.')
})

test('rejects a request without the secret token header before parsing the body', async () => {
  const { sender, calls } = createFakeSender()
  const { generateReply, prompts } = createFakeGenerator()

  const res = await post(createApp(sender, generateReply), '{not json', null)

  assert.equal(res.status, 401)
  assert.deepEqual(await res.json(), { ok: false, error: 'Unauthorized' })
  assert.equal(calls.length, 0)
  assert.equal(prompts.length, 0)
})

test('rejects a wrong secret token', async () => {
  const { sender, calls } = createFakeSender()
  const { generateReply } = createFakeGenerator()

  const res = await post(createApp(sender, generateReply), textUpdate('hi'), 'wrong-secret')

  assert.equal(res.status, 401)
  assert.equal(calls.length, 0)
})

test('rejects a secret token of a different length without throwing', async () => {
  const { sender, calls } = createFakeSender()
  const { generateReply } = createFakeGenerator()

  const res = await post(createApp(sender, generateReply), textUpdate('hi'), 'short')

  assert.equal(res.status, 401)
  assert.equal(calls.length, 0)
})

test('acknowledges updates that carry no message', async () => {
  const { sender, calls } = createFakeSender()
  const { generateReply, prompts } = createFakeGenerator()

  const res = await post(createApp(sender, generateReply), {
    update_id: 5,
    message_reaction: { chat: { id: 7, type: 'private' }, message_id: 1, date: 1 },
  })

  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), {
    ok: true,
    replied: false,
    reason: 'update carries no message',
  })
  assert.equal(calls.length, 0)
  assert.equal(prompts.length, 0)
})

test('answers media without a caption with a notice instead of calling the model', async () => {
  const { sender, calls } = createFakeSender()
  const { generateReply, prompts } = createFakeGenerator()

  const res = await post(createApp(sender, generateReply), {
    update_id: 6,
    message: {
      message_id: 11,
      date: 1_735_689_600,
      chat: { id: 7, type: 'private' },
      photo: [{ file_id: 'abc', file_unique_id: 'def', width: 90, height: 90 }],
    },
  })

  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), {
    ok: true,
    replied: false,
    reason: 'message has no text',
  })
  assert.equal(prompts.length, 0)
  assert.equal(calls[0]?.text, NO_TEXT_REPLY)
})

test('answers blank text with the same notice', async () => {
  const { sender, calls } = createFakeSender()
  const { generateReply, prompts } = createFakeGenerator()

  const res = await post(createApp(sender, generateReply), textUpdate('   '))

  assert.equal(res.status, 200)
  assert.equal(prompts.length, 0)
  assert.equal(calls[0]?.text, NO_TEXT_REPLY)
})

test('returns 400 for malformed JSON and for non-object bodies', async () => {
  const { sender, calls } = createFakeSender()
  const { generateReply } = createFakeGenerator()

  const malformed = await post(createApp(sender, generateReply), '{not json')
  assert.equal(malformed.status, 400)
  assert.deepEqual(await malformed.json(), { ok: false, error: 'Expected a JSON object' })

  const array = await post(createApp(sender, generateReply), [])
  assert.equal(array.status, 400)

  assert.equal(calls.length, 0)
})

test('truncates an oversized model reply by code point without splitting emoji', async () => {
  const { sender, calls } = createFakeSender()
  const { generateReply } = createFakeGenerator(() => '😀'.repeat(5000))

  const res = await post(createApp(sender, generateReply), textUpdate('hi'))
  assert.equal(res.status, 200)

  const text = calls[0]!.text
  const codePoints = [...text]
  assert.equal(codePoints.length, 4096)
  assert.equal(codePoints.at(-1), '…')
  assert.equal(text.isWellFormed(), true)
  assert.equal(text.slice(0, -1), '😀'.repeat(4095))
})

test('sends a fallback when the model call fails, so the chat is not ignored', async (t) => {
  const errorLog = t.mock.method(console, 'error', () => {})
  const { sender, calls } = createFakeSender()
  const { generateReply } = createFakeGenerator(() => {
    throw new Error('AI Gateway returned 429')
  })

  const res = await post(createApp(sender, generateReply), textUpdate('hi'))

  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), {
    ok: true,
    replied: false,
    reason: 'AI reply failed',
  })
  assert.equal(calls[0]?.text, FALLBACK_REPLY)
  assert.equal(errorLog.mock.callCount(), 1)
})

test('sends a fallback when the model returns no text', async (t) => {
  t.mock.method(console, 'error', () => {})
  const { sender, calls } = createFakeSender()
  const { generateReply } = createFakeGenerator('   ')

  const res = await post(createApp(sender, generateReply), textUpdate('hi'))

  assert.equal(res.status, 200)
  assert.equal(calls[0]?.text, FALLBACK_REPLY)
})

test('returns 500 without a model configuration', async (t) => {
  t.mock.method(console, 'error', () => {})
  const { sender, calls } = createFakeSender()
  const key = process.env.AI_GATEWAY_API_KEY
  process.env.AI_GATEWAY_API_KEY = ''

  try {
    // No injected generator, so the route builds the real one from config.
    const app = createTelegramRoutes({ sender, secret: SECRET })
    const res = await post(app, textUpdate('hi'))

    assert.equal(res.status, 500)
    assert.deepEqual(await res.json(), {
      ok: false,
      error: 'Telegram bot is not configured',
    })
    assert.equal(calls.length, 0)
  } finally {
    if (key === undefined) delete process.env.AI_GATEWAY_API_KEY
    else process.env.AI_GATEWAY_API_KEY = key
  }
})

test('acknowledges a request Telegram itself rejects (4xx) so it is not retried', async (t) => {
  const errorLog = t.mock.method(console, 'error', () => {})
  const { sender } = createFakeSender(
    () => new TelegramApiError('sendMessage', 'Forbidden: bot was blocked by the user', 403)
  )
  const { generateReply } = createFakeGenerator()

  const res = await post(createApp(sender, generateReply), textUpdate('hi'))

  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), {
    ok: true,
    replied: false,
    reason: 'Telegram rejected the reply',
  })
  assert.equal(errorLog.mock.callCount(), 1)
})

test('fails the webhook with 502 when the Bot API has a server error', async (t) => {
  t.mock.method(console, 'error', () => {})
  const { sender } = createFakeSender(
    () => new TelegramApiError('sendMessage', 'Internal Server Error', 500)
  )
  const { generateReply } = createFakeGenerator()

  const res = await post(createApp(sender, generateReply), textUpdate('hi'))

  assert.equal(res.status, 502)
  assert.deepEqual(await res.json(), { ok: false, error: 'Telegram API error' })
})

test('fails the webhook with 502 when the Bot API is unreachable', async (t) => {
  t.mock.method(console, 'error', () => {})
  const { sender } = createFakeSender(() => new Error('connect ECONNREFUSED'))
  const { generateReply } = createFakeGenerator()

  const res = await post(createApp(sender, generateReply), textUpdate('hi'))

  assert.equal(res.status, 502)
})
