import assert from 'node:assert/strict'
import test from 'node:test'
import type { Hono } from 'hono'
import { TelegramApiError, type EchoSender } from '../src/telegram/api.js'
import type { CopyMessagePayload, SendMessagePayload } from '../src/telegram/api.js'
import { createTelegramRoutes, TELEGRAM_SECRET_HEADER } from '../src/routes/telegram.js'

const SECRET = 'test_webhook_secret'

type RecordedCall =
  | { method: 'sendMessage'; payload: SendMessagePayload }
  | { method: 'copyMessage'; payload: CopyMessagePayload }

const createFakeSender = (fail?: (call: RecordedCall) => Error | undefined) => {
  const calls: RecordedCall[] = []

  const record = (call: RecordedCall): void => {
    calls.push(call)
    const error = fail?.(call)
    if (error) throw error
  }

  const sender: EchoSender = {
    async sendMessage(payload) {
      record({ method: 'sendMessage', payload })
    },
    async copyMessage(payload) {
      record({ method: 'copyMessage', payload })
    },
  }

  return { sender, calls }
}

const createApp = (sender: EchoSender, secret: string | undefined = SECRET): Hono =>
  createTelegramRoutes({ sender, secret })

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

test('echoes text through sendMessage, replying to the original message', async () => {
  const { sender, calls } = createFakeSender()
  const res = await post(createApp(sender), textUpdate('hello <b>world</b>'))

  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true })
  assert.equal(calls.length, 1)

  const call = calls[0]!
  assert.equal(call.method, 'sendMessage')
  if (call.method !== 'sendMessage') return

  assert.equal(call.payload.chat_id, 7)
  assert.equal(call.payload.text, 'hello <b>world</b>')
  assert.equal(call.payload.link_preview_options?.is_disabled, true)
  assert.deepEqual(call.payload.reply_parameters, {
    message_id: 42,
    allow_sending_without_reply: true,
  })
})

test('rejects a request without the secret token header before parsing the body', async () => {
  const { sender, calls } = createFakeSender()
  const res = await post(createApp(sender), '{not json', null)

  assert.equal(res.status, 401)
  assert.deepEqual(await res.json(), { ok: false, error: 'Unauthorized' })
  assert.equal(calls.length, 0)
})

test('rejects a wrong secret token', async () => {
  const { sender, calls } = createFakeSender()
  const res = await post(createApp(sender), textUpdate('hi'), 'wrong-secret')

  assert.equal(res.status, 401)
  assert.equal(calls.length, 0)
})

test('rejects a secret token of a different length without throwing', async () => {
  const { sender, calls } = createFakeSender()
  const res = await post(createApp(sender), textUpdate('hi'), 'short')

  assert.equal(res.status, 401)
  assert.equal(calls.length, 0)
})

test('acknowledges updates that carry no message', async () => {
  const { sender, calls } = createFakeSender()
  const res = await post(createApp(sender), {
    update_id: 5,
    message_reaction: { chat: { id: 7, type: 'private' }, message_id: 1, date: 1 },
  })

  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), {
    ok: true,
    echoed: false,
    reason: 'update carries no echoable message',
  })
  assert.equal(calls.length, 0)
})

test('copies media without a caption back to the chat', async () => {
  const { sender, calls } = createFakeSender()
  const res = await post(createApp(sender), {
    update_id: 6,
    message: {
      message_id: 11,
      date: 1_735_689_600,
      chat: { id: 7, type: 'private' },
      photo: [{ file_id: 'abc', file_unique_id: 'def', width: 90, height: 90 }],
    },
  })

  assert.equal(res.status, 200)
  assert.equal(calls.length, 1)

  const call = calls[0]!
  assert.equal(call.method, 'copyMessage')
  if (call.method !== 'copyMessage') return

  assert.deepEqual(call.payload, {
    chat_id: 7,
    from_chat_id: 7,
    message_id: 11,
    reply_parameters: { message_id: 11, allow_sending_without_reply: true },
  })
})

test('echoes the caption of a media message as text', async () => {
  const { sender, calls } = createFakeSender()
  const res = await post(createApp(sender), {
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
  assert.equal(calls.length, 1)

  const call = calls[0]!
  assert.equal(call.method, 'sendMessage')
  if (call.method !== 'sendMessage') return
  assert.equal(call.payload.text, 'look at this')
})

test('falls back to copyMessage when the text is blank', async () => {
  const { sender, calls } = createFakeSender()
  const res = await post(createApp(sender), textUpdate('   '))

  assert.equal(res.status, 200)
  assert.equal(calls[0]?.method, 'copyMessage')
})

test('returns 400 for malformed JSON and for non-object bodies', async () => {
  const { sender, calls } = createFakeSender()

  const malformed = await post(createApp(sender), '{not json')
  assert.equal(malformed.status, 400)
  assert.deepEqual(await malformed.json(), { ok: false, error: 'Expected a JSON object' })

  const array = await post(createApp(sender), [])
  assert.equal(array.status, 400)

  assert.equal(calls.length, 0)
})

test('truncates oversized text by code point without splitting emoji', async () => {
  const { sender, calls } = createFakeSender()
  const text = '😀'.repeat(5000)

  const res = await post(createApp(sender), textUpdate(text))
  assert.equal(res.status, 200)

  const call = calls[0]!
  assert.equal(call.method, 'sendMessage')
  if (call.method !== 'sendMessage') return

  const codePoints = [...call.payload.text]
  assert.equal(codePoints.length, 4096)
  assert.equal(codePoints.at(-1), '…')
  assert.equal(call.payload.text.isWellFormed(), true)
  assert.equal(call.payload.text.slice(0, -1), '😀'.repeat(4095))
})

test('acknowledges a request Telegram itself rejects (4xx) so it is not retried', async (t) => {
  const errorLog = t.mock.method(console, 'error', () => {})
  const { sender } = createFakeSender(() => new TelegramApiError('sendMessage', 'Forbidden: bot was blocked by the user', 403))

  const res = await post(createApp(sender), textUpdate('hi'))

  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true, echoed: false, reason: 'Telegram rejected the reply' })
  assert.equal(errorLog.mock.callCount(), 1)
})

test('fails the webhook with 502 when the Bot API has a server error', async (t) => {
  t.mock.method(console, 'error', () => {})
  const { sender } = createFakeSender(() => new TelegramApiError('sendMessage', 'Internal Server Error', 500))

  const res = await post(createApp(sender), textUpdate('hi'))

  assert.equal(res.status, 502)
  assert.deepEqual(await res.json(), { ok: false, error: 'Telegram API error' })
})

test('fails the webhook with 502 when the Bot API is unreachable', async (t) => {
  t.mock.method(console, 'error', () => {})
  const { sender } = createFakeSender(() => new Error('connect ECONNREFUSED'))

  const res = await post(createApp(sender), textUpdate('hi'))

  assert.equal(res.status, 502)
})
