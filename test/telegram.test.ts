import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import type { UIMessage } from 'ai'
import type { DaytonaWorkspace } from '../src/daytona/workspace.js'
import {
  TelegramApi,
  type SendDocumentPayload,
  type SendMessagePayload,
} from '../src/telegram/api.js'
import {
  buildTelegramFileUrl,
  getMessageAttachments,
  parseTelegramFileUrl,
} from '../src/telegram/files.js'
import {
  extractDeliveredFiles,
  planTelegramOutbound,
  type TelegramOutboundFile,
} from '../src/telegram/outbound.js'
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
  createTelegramChatChannel,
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
  clerkUserId: 'user_test',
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
  clerkUserId: 'user_test',
  message: {
    message_id: 12,
    date: 1_735_689_600,
    chat: { id: 7, type: 'private' },
    ...(caption === undefined ? {} : { caption }),
    photo: [
      { file_id: 'small', file_unique_id: 'small-u', width: 90, height: 90 },
      {
        file_id: 'large',
        file_unique_id: 'large-u',
        width: 1280,
        height: 960,
        file_size: 123_456,
      },
    ],
  },
})

const documentUpdate = (
  caption?: string,
  overrides: {
    fileId?: string
    fileName?: string
    mimeType?: string
    fileSize?: number
  } = {}
): TelegramWebhookEvent => ({
  update_id: 1002,
  clerkUserId: 'user_test',
  message: {
    message_id: 13,
    date: 1_735_689_600,
    chat: { id: 7, type: 'private' },
    from: { id: 7, is_bot: false, first_name: 'Test', username: 'test' },
    ...(caption === undefined ? {} : { caption }),
    document: {
      file_id: overrides.fileId ?? 'lease-file-id',
      file_unique_id: 'lease-unique',
      file_name: overrides.fileName ?? 'Simple-1-Page-Residential-Lease-Agreement.pdf',
      mime_type: overrides.mimeType ?? 'application/pdf',
      file_size: overrides.fileSize ?? 152_576,
    },
  },
})

/** Unwrap the channel inbound result for a message event. */
const inboundMessage = (event: TelegramWebhookEvent): UIMessage => {
  const result = telegramChatChannel.inbound(event)
  assert.ok(typeof result === 'object' && result !== null)
  const message = 'message' in result ? result.message : result
  assert.notEqual(typeof message, 'string')
  return message as UIMessage
}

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

test('declares one endpoint, one chat surface and one session per linked Clerk user', () => {
  assert.equal(telegramEndpoint.id, TELEGRAM_ENDPOINT_ID)
  assert.equal(telegramChatChannel.endpointId, TELEGRAM_ENDPOINT_ID)
  assert.equal(telegramChatChannel.id, TELEGRAM_CHANNEL_ID)

  // The key template is compiled to the endpoint-body namespace at declaration.
  assert.equal(
    telegramChatChannel.key,
    'telegram:{body.clerkUserId || body.message.chat.id}'
  )
  assert.equal(
    TELEGRAM_SESSION_KEY,
    'telegram:{event.clerkUserId || event.message.chat.id}'
  )

  assert.equal(telegramChatChannel.filter, TEXT_UPDATE_FILTER)
  assert.notEqual(NO_TEXT_UPDATE_FILTER, TEXT_UPDATE_FILTER)
})

test('the webhook filters accept documents and other media messages', () => {
  assert.match(TEXT_UPDATE_FILTER, /event\.clerkUserId != null/)
  assert.match(TEXT_UPDATE_FILTER, /event\.message\.chat\.type == 'private'/)
  assert.match(TEXT_UPDATE_FILTER, /event\.message\.document != null/)
  assert.match(TEXT_UPDATE_FILTER, /event\.message\.photo != null/)
  assert.match(TEXT_UPDATE_FILTER, /event\.message\.caption != null/)
  assert.match(TEXT_UPDATE_FILTER, /event\.message\.video != null/)
  assert.match(NO_TEXT_UPDATE_FILTER, /event\.clerkUserId != null/)
  assert.match(NO_TEXT_UPDATE_FILTER, /event\.message\.chat\.type == 'private'/)
  assert.match(NO_TEXT_UPDATE_FILTER, /event\.message\.document == null/)
  assert.match(NO_TEXT_UPDATE_FILTER, /event\.message\.photo == null/)
})

test('maps a text update to a text-only turn message, and an answerless update to nothing', () => {
  const uiMessage = inboundMessage(textUpdate('hello there'))
  assert.equal(uiMessage.role, 'user')
  assert.deepEqual(uiMessage.parts, [{ type: 'text', text: 'hello there' }])

  const captioned = inboundMessage(photoUpdate('a caption'))
  assert.match(captioned.parts[0]?.type === 'text' ? captioned.parts[0].text : '', /a caption/)
  assert.equal(captioned.parts.filter((part) => part.type === 'file').length, 1)

  const barePhoto = inboundMessage(photoUpdate())
  assert.equal(barePhoto.parts.some((part) => part.type === 'file'), true)
  assert.equal(
    barePhoto.parts.some((part) => part.type === 'text' && /attached a file/i.test(part.text)),
    true
  )

  assert.equal(telegramChatChannel.inbound({ update_id: 2 }), '')
})

test('accepts a PDF document upload and exposes a downloadable file part', () => {
  const uiMessage = inboundMessage(
    documentUpdate('add mock signatures to this lease and return the PDF')
  )

  const text = uiMessage.parts
    .filter((part) => part.type === 'text')
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('\n')
  assert.match(text, /add mock signatures to this lease and return the PDF/)
  assert.match(text, /Simple-1-Page-Residential-Lease-Agreement\.pdf/)
  assert.match(text, /application\/pdf/)
  assert.match(text, /uploads\//)

  const filePart = uiMessage.parts.find((part) => part.type === 'file')
  assert.ok(filePart && filePart.type === 'file')
  assert.equal(filePart.mediaType, 'application/pdf')
  assert.equal(filePart.filename, 'Simple-1-Page-Residential-Lease-Agreement.pdf')

  const reference = parseTelegramFileUrl(new URL(filePart.url))
  assert.deepEqual(reference, {
    fileId: 'lease-file-id',
    fileName: 'Simple-1-Page-Residential-Lease-Agreement.pdf',
    mimeType: 'application/pdf',
    chatId: 'user_test',
  })
})

test('picks the largest Telegram photo and skips file parts over the 20 MB download limit', () => {
  const attachments = getMessageAttachments(photoUpdate().message!)
  assert.equal(attachments.length, 1)
  assert.equal(attachments[0]?.fileId, 'large')
  assert.equal(attachments[0]?.mimeType, 'image/jpeg')

  const tooLarge = inboundMessage(
    documentUpdate('read this', { fileSize: 21 * 1024 * 1024 })
  )
  assert.equal(tooLarge.parts.some((part) => part.type === 'file'), false)
  assert.equal(
    tooLarge.parts.some(
      (part) => part.type === 'text' && /too large to download/i.test(part.text)
    ),
    true
  )
})

test('builds and parses only synthetic Telegram file URLs', () => {
  const url = buildTelegramFileUrl({
    fileId: 'abc+/=',
    fileName: 'my lease.pdf',
    mimeType: 'application/pdf',
    chatId: -100123,
  })
  assert.deepEqual(parseTelegramFileUrl(new URL(url)), {
    fileId: 'abc+/=',
    fileName: 'my lease.pdf',
    mimeType: 'application/pdf',
    chatId: '-100123',
  })
  assert.equal(parseTelegramFileUrl(new URL('https://example.com/file/abc')), null)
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

test('downloads an uploaded Telegram file and stages it in the sandbox', async () => {
  const staged: { chatId: string; filename: string; data: Uint8Array }[] = []
  const api = {
    getFile: async (fileId: string) => ({
      file_id: fileId,
      file_unique_id: 'unique',
      file_path: 'documents/file_1.pdf',
      file_size: 4,
    }),
    downloadFile: async () => new Uint8Array([1, 2, 3, 4]),
  } as unknown as TelegramApi
  const workspace = {
    stageUpload: async (chatId: string, filename: string, data: Uint8Array) => {
      staged.push({ chatId, filename, data })
      return { path: `uploads/${filename}` }
    },
  } as unknown as DaytonaWorkspace

  const channel = createTelegramChatChannel({ getApi: () => api, workspace })
  const result = await channel.download?.(
    new URL(
      buildTelegramFileUrl({
        fileId: 'lease-file-id',
        fileName: 'lease.pdf',
        mimeType: 'application/pdf',
        chatId: 7,
      })
    ),
    { handle: { chatId: 7 } }
  )

  assert.deepEqual([...(result?.data ?? [])], [1, 2, 3, 4])
  assert.equal(result?.mediaType, 'application/pdf')
  assert.equal(staged.length, 1)
  assert.equal(staged[0]?.chatId, '7')
  assert.equal(staged[0]?.filename, 'lease.pdf')
  assert.deepEqual([...(staged[0]?.data ?? [])], [1, 2, 3, 4])
})

test('stages an upload under the Clerk-scoped file URL, not the bound chat handle', async () => {
  const staged: { chatId: string; filename: string }[] = []
  const api = {
    getFile: async (fileId: string) => ({
      file_id: fileId,
      file_path: 'documents/file_1.pdf',
      file_size: 4,
    }),
    downloadFile: async () => new Uint8Array([1, 2, 3, 4]),
  } as unknown as TelegramApi
  const workspace = {
    stageUpload: async (chatId: string, filename: string) => {
      staged.push({ chatId, filename })
      return { path: `uploads/${filename}` }
    },
  } as unknown as DaytonaWorkspace
  const channel = createTelegramChatChannel({ getApi: () => api, workspace })

  await channel.download?.(
    new URL(
      buildTelegramFileUrl({
        fileId: 'lease-file-id',
        fileName: 'lease.pdf',
        mimeType: 'application/pdf',
        chatId: 'user_test',
      })
    ),
    { handle: { chatId: 7, replyToMessageId: 42 } }
  )

  assert.deepEqual(staged, [{ chatId: 'user_test', filename: 'lease.pdf' }])
})

test('download ignores URLs that do not belong to Telegram', async () => {
  const channel = createTelegramChatChannel({
    getApi: () => {
      throw new Error('API should not be called')
    },
    workspace: {} as DaytonaWorkspace,
  })

  assert.equal(await channel.download?.(new URL('https://example.com/a.pdf'), {}), null)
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

test('posts to the current delivery chat instead of a stale bound handle', async (t) => {
  const calls = stubBotApi(t)

  await telegramChatChannel.send?.(
    { text: 'Reply in this chat.' },
    {
      event: textUpdate('hello from another linked chat'),
      mode: 'final',
      final: true,
      bound: false,
      handle: { chatId: -100999, replyToMessageId: 1 },
    }
  )

  assert.equal(calls[0]?.payload.chat_id, 7)
  assert.equal(calls[0]?.payload.reply_parameters?.message_id, 42)
})

test('extracts queued files from tool output and plans the channel reply', () => {
  const file: TelegramOutboundFile = {
    sandboxId: 'sandbox-1',
    path: '/home/daytona/workspace/outputs/signed-lease.pdf',
    filename: 'signed-lease.pdf',
    mimeType: 'application/pdf',
    size: 152_576,
  }
  const message = {
    id: 'assistant-1',
    role: 'assistant',
    parts: [
      {
        type: 'tool-sandbox_send_file',
        toolCallId: 'call-1',
        state: 'output-available',
        input: { path: 'outputs/signed-lease.pdf' },
        output: { ok: true, message: 'Queued', attachments: [file] },
      },
      { type: 'text', text: 'Here is your signed lease.' },
    ],
  }

  assert.deepEqual(extractDeliveredFiles(message as never), [file])
  const outbound = planTelegramOutbound({
    text: 'Here is your signed lease.',
    message: message as never,
    final: true,
    stopped: false,
  })
  assert.equal(outbound?.text, 'Here is your signed lease.')
  assert.deepEqual(outbound?.files, [file])
})

test('sends the reply text and uploads each queued file through the Bot API', async () => {
  const sentMessages: SendMessagePayload[] = []
  const sentDocuments: SendDocumentPayload[] = []
  const downloaded: { sandboxId: string; path: string }[] = []

  const api = {
    sendMessage: async (payload: SendMessagePayload) => {
      sentMessages.push(payload)
      return { message_id: 100, date: 0, chat: { id: 7, type: 'private' } }
    },
    sendDocument: async (payload: SendDocumentPayload) => {
      sentDocuments.push(payload)
      return { message_id: 101, date: 0, chat: { id: 7, type: 'private' } }
    },
  } as unknown as TelegramApi
  const workspace = {
    downloadArtifact: async (sandboxId: string, path: string) => {
      downloaded.push({ sandboxId, path })
      return new Uint8Array([5, 6, 7])
    },
  } as unknown as DaytonaWorkspace
  const channel = createTelegramChatChannel({ getApi: () => api, workspace })
  const file: TelegramOutboundFile = {
    sandboxId: 'sandbox-1',
    path: '/home/daytona/workspace/outputs/signed-lease.pdf',
    filename: 'signed-lease.pdf',
    mimeType: 'application/pdf',
    size: 3,
  }

  const result = await channel.send?.(
    { text: 'Done — here is the signed lease.', files: [file] },
    { event: textUpdate('add signatures'), mode: 'final', final: true, bound: false }
  )

  assert.deepEqual(result, { ref: '101' })
  assert.equal(sentMessages.length, 1)
  assert.match(sentMessages[0]!.text, /signed lease/)
  assert.equal(sentDocuments.length, 1)
  assert.equal(sentDocuments[0]?.chat_id, 7)
  assert.equal(sentDocuments[0]?.document.filename, 'signed-lease.pdf')
  assert.equal(sentDocuments[0]?.document.mimeType, 'application/pdf')
  assert.deepEqual([...(sentDocuments[0]?.document.data ?? [])], [5, 6, 7])
  assert.deepEqual(downloaded, [
    {
      sandboxId: 'sandbox-1',
      path: '/home/daytona/workspace/outputs/signed-lease.pdf',
    },
  ])
})

test('sends a file-only reply when the model produced no text', async () => {
  const sentMessages: SendMessagePayload[] = []
  const sentDocuments: SendDocumentPayload[] = []
  const api = {
    sendMessage: async (payload: SendMessagePayload) => {
      sentMessages.push(payload)
      return { message_id: 1, date: 0, chat: { id: 7, type: 'private' } }
    },
    sendDocument: async (payload: SendDocumentPayload) => {
      sentDocuments.push(payload)
      return { message_id: 2, date: 0, chat: { id: 7, type: 'private' } }
    },
  } as unknown as TelegramApi
  const workspace = {
    downloadArtifact: async () => new Uint8Array([1]),
  } as unknown as DaytonaWorkspace
  const channel = createTelegramChatChannel({ getApi: () => api, workspace })

  await channel.send?.(
    {
      text: '',
      files: [
        {
          sandboxId: 'sandbox-1',
          path: '/home/daytona/workspace/outputs/out.png',
          filename: 'out.png',
          mimeType: 'image/png',
        },
      ],
    },
    { event: textUpdate('send me a file'), mode: 'final', final: true, bound: false }
  )

  assert.equal(sentMessages.length, 0)
  assert.equal(sentDocuments.length, 1)
  assert.equal(sentDocuments[0]?.reply_parameters?.message_id, 42)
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

test('Bot API file methods use the token URL without leaking it in errors', async (t) => {
  const calls: { url: string; init?: RequestInit }[] = []
  const original = globalThis.fetch

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    if (url.endsWith('/getFile')) {
      return new Response(
        JSON.stringify({
          ok: true,
          result: { file_id: 'abc', file_unique_id: 'u', file_path: 'documents/a.pdf' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    }
    if (url.includes('/file/bot')) {
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 })
    }
    return new Response(
      JSON.stringify({ ok: false, error_code: 400, description: 'Bad Request: file is too big' }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  }) as typeof fetch

  t.after(() => {
    globalThis.fetch = original
  })

  const api = new TelegramApi({
    token: 'SECRET-BOT-TOKEN',
    apiBaseUrl: 'https://api.telegram.test',
  })

  const file = await api.getFile('abc')
  assert.equal(file.file_path, 'documents/a.pdf')
  assert.deepEqual([...(await api.downloadFile(file.file_path!))], [1, 2, 3])
  assert.match(calls[1]!.url, /\/file\/botSECRET-BOT-TOKEN\/documents\/a\.pdf$/)

  await assert.rejects(
    api.sendDocument({
      chat_id: 7,
      document: { data: new Uint8Array([1]), filename: 'a.pdf', mimeType: 'application/pdf' },
    }),
    (error: unknown) => {
      assert.match(String(error), /sendDocument failed: Bad Request: file is too big/)
      assert.doesNotMatch(String(error), /SECRET-BOT-TOKEN/)
      return true
    }
  )

  const upload = calls[2]!
  assert.ok(upload.init?.body instanceof FormData)
  assert.equal(upload.init.body.get('chat_id'), '7')
  assert.equal(upload.init.body.get('document') instanceof Blob, true)
})

test('the no-text notice never asks the model anything', () => {
  assert.match(NO_TEXT_REPLY, /text messages/)
  assert.match(NO_TEXT_REPLY, /photos, and documents/)
  assert.equal(planReply({ chatId: 7 }, NO_TEXT_REPLY).text, NO_TEXT_REPLY)
})
