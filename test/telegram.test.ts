import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import type { SendMessagePayload } from '../src/telegram/api.js'
import {
  MAX_MESSAGE_TEXT,
  NO_TEXT_REPLY,
  getMessageText,
  planReply,
  toReplyTarget,
} from '../src/telegram/reply.js'
import type { TelegramWebhookEvent } from '../src/telegram/types.js'
import { getIncomingMessage } from '../src/telegram/update.js'
import {
  NO_TEXT_UPDATE_FILTER,
  TELEGRAM_CHANNEL_ID,
  TELEGRAM_ENDPOINT_ID,
  TELEGRAM_SESSION_KEY,
  TEXT_UPDATE_FILTER,
  telegramChatChannel,
  telegramEndpoint,
} from '../src/trigger/telegram.js'

/**
 * The Bot API is not called for real: `TelegramApi` resolves `fetch` when it is
 * constructed, so replacing the global before a send is enough.
 */
process.env.TELEGRAM_BOT_TOKEN = 'test-token'

const textUpdate = (
  text: string,
  { chatId = 7, messageId = 42 }: { chatId?: number; messageId?: number } = {}
): TelegramWebhookEvent => ({
  update_id: 1000,
  message: {
    message_id: messageId,
    date: 1_735_689_600,
    chat: { id: chatId, type: 'private' },
    from: { id: chatId, is_bot: false, first_name: 'Test', username: 'test' },
    text,
  },
})

const photoUpdate = (caption?: string): TelegramWebhookEvent => ({
  update_id: 1001,
  message: {
    message_id: 12,
    date: 1_735_689_600,
    chat: { id: 7, type: 'private' },
    ...(caption === undefined ? {} : { caption }),
    photo: [{ file_id: 'abc', file_unique_id: 'def', width: 90, height: 90 }],
  },
})

/** Records the Bot API calls a send makes, and answers them successfully. */
const stubBotApi = (t: TestContext) => {
  const calls: { url: string; payload: SendMessagePayload }[] = []
  const original = globalThis.fetch

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), payload: JSON.parse(String(init?.body)) })
    return new Response(JSON.stringify({ ok: true, result: {} }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch

  t.after(() => {
    globalThis.fetch = original
  })

  return calls
}

test('narrows a webhook update to the message it carries', () => {
  assert.equal(getIncomingMessage(textUpdate('hi'))?.text, 'hi')

  assert.equal(
    getIncomingMessage({ update_id: 5, message_reaction: { chat: { id: 7 } } }),
    null
  )

  assert.equal(
    getIncomingMessage({ update_id: 5, message: { message_id: 1, chat: { type: 'private' } } }),
    null
  )
})

test('reads a message text, or the caption of a media message', () => {
  assert.equal(getMessageText(textUpdate('  hello  ').message!), 'hello')
  assert.equal(getMessageText(photoUpdate('look at this').message!), 'look at this')
  assert.equal(getMessageText(photoUpdate().message!), '')
})

test('plans a reply that quotes the triggering message', () => {
  const payload = planReply(toReplyTarget(textUpdate('hi').message!), 'Hello!')

  assert.deepEqual(payload, {
    chat_id: 7,
    text: 'Hello!',
    link_preview_options: { is_disabled: true },
    reply_parameters: { message_id: 42, allow_sending_without_reply: true },
  })
})

test('plans a reply without a quote when there is no triggering message', () => {
  assert.deepEqual(planReply({ chatId: -100123 }, 'Hello again!'), {
    chat_id: -100123,
    text: 'Hello again!',
    link_preview_options: { is_disabled: true },
  })
})

test('truncates an oversized reply by code point without splitting emoji', () => {
  const { text } = planReply({ chatId: 7 }, '😀'.repeat(5000))
  const codePoints = [...text]

  assert.equal(codePoints.length, MAX_MESSAGE_TEXT)
  assert.equal(codePoints.at(-1), '…')
  assert.equal(text.isWellFormed(), true)
  assert.equal(text.slice(0, -1), '😀'.repeat(MAX_MESSAGE_TEXT - 1))
})

test('declares one endpoint, one chat surface and one session per Telegram chat', () => {
  assert.equal(telegramEndpoint.id, TELEGRAM_ENDPOINT_ID)
  assert.equal(telegramChatChannel.endpointId, TELEGRAM_ENDPOINT_ID)
  assert.equal(telegramChatChannel.id, TELEGRAM_CHANNEL_ID)

  // The key template is compiled to the endpoint-body namespace at declaration.
  assert.equal(telegramChatChannel.key, 'telegram:{body.message.chat.id}')
  assert.equal(TELEGRAM_SESSION_KEY, 'telegram:{event.message.chat.id}')

  assert.equal(telegramChatChannel.filter, TEXT_UPDATE_FILTER)
  assert.notEqual(NO_TEXT_UPDATE_FILTER, TEXT_UPDATE_FILTER)
})

test('maps an update to the turn text, and an answerless update to nothing', () => {
  assert.equal(telegramChatChannel.inbound(textUpdate('hello there')), 'hello there')
  assert.equal(telegramChatChannel.inbound(photoUpdate('a caption')), 'a caption')
  assert.equal(telegramChatChannel.inbound(photoUpdate()), '')
})

test('binds the session to the chat a channel turn answers into', () => {
  assert.deepEqual(telegramChatChannel.bind?.(textUpdate('hi')), {
    chatId: 7,
    replyToMessageId: 42,
  })

  // A media message is still a message: the filter, not `bind`, keeps these out.
  assert.deepEqual(telegramChatChannel.bind?.(photoUpdate()), {
    chatId: 7,
    replyToMessageId: 12,
  })

  // An update with no message has no chat to bind.
  assert.equal(telegramChatChannel.bind?.({ update_id: 2 }), null)
})

test('posts the reply back to the chat, quoting the triggering message', async (t) => {
  const calls = stubBotApi(t)

  await telegramChatChannel.send?.(
    { text: 'Sure — 42.' },
    { event: textUpdate('what is 6 * 7?'), mode: 'final', final: true, bound: false }
  )

  assert.equal(calls.length, 1)
  assert.match(calls[0]!.url, /\/bot[^/]+\/sendMessage$/)
  assert.deepEqual(calls[0]!.payload, {
    chat_id: 7,
    text: 'Sure — 42.',
    link_preview_options: { is_disabled: true },
    reply_parameters: { message_id: 42, allow_sending_without_reply: true },
  })
})

test('posts through the bound chat when a turn has no triggering event', async (t) => {
  const calls = stubBotApi(t)

  await telegramChatChannel.send?.(
    { text: 'A note from the agent.' },
    { mode: 'final', final: true, bound: true, handle: { chatId: -100123 } }
  )

  assert.deepEqual(calls[0]?.payload, {
    chat_id: -100123,
    text: 'A note from the agent.',
    link_preview_options: { is_disabled: true },
  })
})

test('refuses a reply it has no chat to post into', async () => {
  await assert.rejects(
    telegramChatChannel.send?.(
      { text: 'Nowhere to go' },
      { mode: 'final', final: true, bound: true }
    ) ?? Promise.resolve(),
    /No Telegram chat to reply into/
  )
})

test('surfaces a Bot API rejection so the channel egress can retry it', async (t) => {
  const original = globalThis.fetch

  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({ ok: false, error_code: 500, description: 'Internal Server Error' }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )) as typeof fetch

  t.after(() => {
    globalThis.fetch = original
  })

  await assert.rejects(
    telegramChatChannel.send?.(
      { text: 'reply' },
      { event: textUpdate('hi'), mode: 'final', final: true, bound: false }
    ) ?? Promise.resolve(),
    /sendMessage failed: Internal Server Error/
  )
})

test('the no-text notice never asks the model anything', () => {
  assert.match(NO_TEXT_REPLY, /text messages/)
  assert.equal(planReply({ chatId: 7 }, NO_TEXT_REPLY).text, NO_TEXT_REPLY)
})
