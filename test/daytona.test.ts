import assert from 'node:assert/strict'
import test from 'node:test'
import type { ModelMessage } from 'ai'
import {
  resolveWorkspacePath,
  sandboxChatId,
  type DaytonaWorkspace,
} from '../src/daytona/workspace.js'
import { prepareAttachmentMessages } from '../src/telegram/attachments.js'
import { buildTelegramFileUrl } from '../src/telegram/files.js'
import { createDaytonaTools } from '../src/tools/daytona.js'

const runTool = async (definition: { execute?: unknown }, input: unknown): Promise<unknown> => {
  const execute = definition.execute as (
    input: unknown,
    options: { toolCallId: string; messages: [] }
  ) => Promise<unknown>
  return execute(input, { toolCallId: 'test-call', messages: [] })
}

const makeWorkspace = (overrides: Partial<DaytonaWorkspace> = {}) => {
  const calls: string[] = []
  const workspace: DaytonaWorkspace = {
    ensureSandbox: async () => ({ id: 'sandbox-1' }),
    listFiles: async (chatId, path, depth) => {
      calls.push(`list:${chatId}:${path ?? ''}:${depth ?? ''}`)
      return [
        { name: 'uploads', path: 'uploads', isDirectory: true, size: 0 },
        { name: 'lease.pdf', path: 'uploads/lease.pdf', isDirectory: false, size: 152_576 },
      ]
    },
    readFile: async () => new Uint8Array(),
    writeFile: async (_chatId, path, data) => {
      calls.push(`write:${path}:${typeof data === 'string' ? data.length : data.byteLength}`)
    },
    exec: async (chatId, input) => {
      calls.push(`exec:${chatId}:${input.language}:${input.code}`)
      return { exitCode: 0, stdout: 'done\n' }
    },
    stageUpload: async (_chatId, filename, data) => {
      calls.push(`stage:${filename}:${data.byteLength}`)
      return { path: `uploads/${filename}` }
    },
    inspectFile: async (_chatId, path) => {
      calls.push(`inspect:${path}`)
      const filename = path.split('/').pop() ?? path
      return {
        sandboxId: 'sandbox-1',
        path: `/home/daytona/workspace/${path}`,
        relativePath: path,
        filename,
        mimeType: filename.endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream',
        size: 2_048,
      }
    },
    extractText: async (_chatId, path) => {
      calls.push(`extract:${path}`)
      return 'Lease agreement body'
    },
    downloadArtifact: async () => new Uint8Array([1, 2, 3]),
    computerStart: async () => ({ status: 'active', width: 1024, height: 768 }),
    computerScreenshot: async () => ({
      base64: 'c2NyZWVuc2hvdA==',
      mediaType: 'image/jpeg',
      width: 1024,
      height: 768,
      sizeBytes: 11,
    }),
    computerAction: async (chatId, input) => {
      calls.push(`action:${chatId}:${input.action}`)
      return 'Done'
    },
    ...overrides,
  }
  return { workspace, calls }
}

test('workspace paths cannot escape the per-chat sandbox workspace', () => {
  assert.equal(resolveWorkspacePath(), '/home/daytona/workspace')
  assert.equal(resolveWorkspacePath('uploads/lease.pdf'), '/home/daytona/workspace/uploads/lease.pdf')
  assert.equal(
    resolveWorkspacePath('/home/daytona/workspace/outputs/signed.pdf'),
    '/home/daytona/workspace/outputs/signed.pdf'
  )
  assert.throws(() => resolveWorkspacePath('../etc/passwd'), /inside the workspace/)
  assert.throws(() => resolveWorkspacePath('/etc/passwd'), /inside the workspace/)
})

test('sandbox ownership strips the Clerk and legacy Telegram session prefixes', () => {
  assert.equal(sandboxChatId('clerk:user_abc'), 'user_abc')
  assert.equal(sandboxChatId('telegram:7'), '7')
  assert.equal(sandboxChatId('user_abc'), 'user_abc')
})

test('sandbox_list_files shows workspace files and directories', async () => {
  const { workspace, calls } = makeWorkspace()
  const tools = createDaytonaTools({ chatId: 'telegram:7', workspace })

  const result = await runTool(tools.sandbox_list_files, { depth: 2 })

  assert.match(String(result), /DIR {2}uploads\//)
  assert.match(String(result), /FILE uploads\/lease\.pdf \(149\.0 KB\)/)
  assert.deepEqual(calls, ['list:7::2'])
})

test('sandbox_read_file extracts text and sandbox_write_file writes into the workspace', async () => {
  const { workspace, calls } = makeWorkspace()
  const tools = createDaytonaTools({ chatId: 'telegram:7', workspace })

  const read = await runTool(tools.sandbox_read_file, { path: 'uploads/lease.pdf' })
  assert.match(String(read), /File: uploads\/lease\.pdf/)
  assert.match(String(read), /application\/pdf/)
  assert.match(String(read), /Lease agreement body/)

  const written = await runTool(tools.sandbox_write_file, {
    path: 'scripts/check.py',
    content: 'print("ok")\n',
  })
  assert.match(String(written), /Wrote 12 characters to scripts\/check\.py/)

  assert.deepEqual(calls, ['inspect:uploads/lease.pdf', 'extract:uploads/lease.pdf', 'write:scripts/check.py:12'])
})

test('sandbox_run executes python or shell code and reports the exit code', async () => {
  const { workspace, calls } = makeWorkspace()
  const tools = createDaytonaTools({ chatId: 'telegram:7', workspace })

  const python = await runTool(tools.sandbox_run, {
    code: 'print("hello")',
  })
  assert.match(String(python), /^Exit code: 0\n/)
  assert.match(String(python), /done/)

  await runTool(tools.sandbox_run, {
    language: 'shell',
    code: 'ls -la',
    timeoutSeconds: 30,
  })

  assert.match(calls[0] ?? '', /^exec:7:python:/)
  assert.equal(calls[1], 'exec:7:shell:ls -la')
})

test('sandbox_send_file queues an existing file for Telegram delivery', async () => {
  const { workspace } = makeWorkspace()
  const tools = createDaytonaTools({ chatId: 'telegram:7', workspace })

  const result = (await runTool(tools.sandbox_send_file, {
    path: 'outputs/signed-lease.pdf',
    filename: 'signed-lease.pdf',
  })) as {
    ok: boolean
    message: string
    attachments: Array<Record<string, unknown>>
  }

  assert.equal(result.ok, true)
  assert.match(result.message, /Queued signed-lease\.pdf/)
  assert.deepEqual(result.attachments, [
    {
      sandboxId: 'sandbox-1',
      path: '/home/daytona/workspace/outputs/signed-lease.pdf',
      filename: 'signed-lease.pdf',
      mimeType: 'application/pdf',
      size: 2_048,
    },
  ])
})

test('sandbox_send_file refuses a file over Telegram’s upload limit', async () => {
  const { workspace } = makeWorkspace({
    inspectFile: async (_chatId, path) => ({
      sandboxId: 'sandbox-1',
      path: `/home/daytona/workspace/${path}`,
      relativePath: path,
      filename: 'huge.pdf',
      mimeType: 'application/pdf',
      size: 51 * 1024 * 1024,
    }),
  })
  const tools = createDaytonaTools({ chatId: 'telegram:7', workspace })

  const result = (await runTool(tools.sandbox_send_file, {
    path: 'outputs/huge.pdf',
  })) as { ok: boolean; message: string; attachments: unknown[] }

  assert.equal(result.ok, false)
  assert.match(result.message, /50 MB upload limit/)
  assert.equal(result.attachments.length, 0)
})

test('computer tools start the desktop, return screenshots to the model, and act', async () => {
  const { workspace, calls } = makeWorkspace()
  const tools = createDaytonaTools({ chatId: 'telegram:7', workspace })

  const started = await runTool(tools.computer_start, {})
  assert.match(String(started), /1024x768/)

  const screenshot = await runTool(tools.computer_screenshot, {})
  assert.equal((screenshot as { ok: boolean }).ok, true)
  assert.equal((screenshot as { base64: string }).base64, 'c2NyZWVuc2hvdA==')

  const toModelOutput = tools.computer_screenshot.toModelOutput as (options: {
    output: unknown
    toolCallId: string
    input: unknown
  }) => unknown
  const modelOutput = toModelOutput({
    output: screenshot,
    toolCallId: 'test-call',
    input: {},
  }) as {
    type: string
    value: Array<{ type: string; text?: string; mediaType?: string }>
  }
  assert.equal(modelOutput.type, 'content')
  assert.match(modelOutput.value[0]?.text ?? '', /1024x768/)
  assert.equal(modelOutput.value[1]?.type, 'file')
  assert.equal(modelOutput.value[1]?.mediaType, 'image/jpeg')

  const action = await runTool(tools.computer_action, {
    action: 'click',
    x: 120,
    y: 240,
  })
  assert.match(String(action), /Take a computer_screenshot/)
  assert.equal(calls.at(-1), 'action:7:click')
})

test('unsupported Telegram documents are converted to text before the model call', async () => {
  const { workspace } = makeWorkspace()
  const documentUrl = buildTelegramFileUrl({
    fileId: 'doc-id',
    fileName: 'lease.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    chatId: 7,
  })
  const messages: ModelMessage[] = [
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Summarize this lease.' },
        {
          type: 'file',
          mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          filename: 'lease.docx',
          data: { type: 'url', url: new URL(documentUrl) },
        },
      ],
    },
  ]

  const prepared = await prepareAttachmentMessages(messages, 'telegram:7', workspace)
  const content = prepared[0]?.content
  assert.ok(Array.isArray(content))
  assert.equal(content.some((part) => part.type === 'file'), false)
  const text = content
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
  assert.match(text, /Text extracted from attached file "lease\.docx"/)
  assert.match(text, /Lease agreement body/)
})

test('native PDF attachments stay as file parts for the model', async () => {
  const { workspace } = makeWorkspace()
  const documentUrl = buildTelegramFileUrl({
    fileId: 'pdf-id',
    fileName: 'lease.pdf',
    mimeType: 'application/pdf',
    chatId: 7,
  })
  const messages: ModelMessage[] = [
    {
      role: 'user',
      content: [
        {
          type: 'file',
          mediaType: 'application/pdf',
          filename: 'lease.pdf',
          data: { type: 'url', url: new URL(documentUrl) },
        },
      ],
    },
  ]

  const prepared = await prepareAttachmentMessages(messages, 'telegram:7', workspace)
  const content = prepared[0]?.content
  assert.ok(Array.isArray(content))
  assert.equal(content.some((part) => part.type === 'file'), true)
})
