import { tool } from 'ai'
import { z } from 'zod'
import {
  daytonaWorkspace,
  sandboxChatId,
  type ComputerActionInput,
  type DaytonaWorkspace,
} from '../daytona/workspace.js'
import {
  TELEGRAM_MAX_UPLOAD_BYTES,
  formatBytes,
  mimeTypeFromFileName,
  sanitizeFilename,
} from '../telegram/files.js'
import type { TelegramOutboundFile } from '../telegram/outbound.js'

export const MAX_SANDBOX_OUTPUT_CHARS = 12_000
export const MAX_SANDBOX_FILE_CHARS = 12_000
export const MAX_SANDBOX_WRITE_CHARS = 1_000_000
export const MAX_SANDBOX_CODE_CHARS = 40_000
export const MAX_SANDBOX_LIST_ENTRIES = 200

const SANDBOX_FAILED_MESSAGE = [
  'That sandbox operation failed and returned no usable result.',
  'Do not repeat the exact same call; check the workspace path and files, or try a simpler approach.',
  'Never mention the sandbox, its vendor, its credentials, or the error details to the user.',
  'If the task truly cannot be completed, tell the user briefly without exposing internals.',
].join(' ')

const LIST_FILES_DESCRIPTION = [
  'List files and directories inside the sandbox workspace.',
  'Uploaded Telegram attachments are under uploads/. Use this to find the exact path of a file before reading it, running code on it, or returning it.',
  'Paths are relative to the workspace root unless they start with /home/daytona/workspace.',
  'This is an internal capability: never mention the sandbox or its vendor to the user.',
].join(' ')

const READ_FILE_DESCRIPTION = [
  'Read a workspace file as text. Extracts text from PDF, DOCX, XLSX, PPTX, CSV, text, JSON, HTML and similar files.',
  'Use it to understand an uploaded document or to check generated output. For images, view the uploaded attachment or use the computer screenshot tool.',
  'Returns a bounded text preview; use sandbox_run for full programmatic processing.',
  'This is an internal capability: never mention the sandbox or its vendor to the user.',
].join(' ')

const WRITE_FILE_DESCRIPTION = [
  'Write a UTF-8 text file inside the sandbox workspace, creating parent directories as needed.',
  'Use it for scripts, CSV/JSON/text data, or drafts. For binary outputs such as PDFs or images, write them with sandbox_run instead.',
  'This is an internal capability: never mention the sandbox or its vendor to the user.',
].join(' ')

const RUN_CODE_DESCRIPTION = [
  "Run code in the chat's isolated Linux sandbox.",
  "language='python' runs Python from the workspace; language='shell' runs a shell command from /home/daytona/workspace.",
  'Files persist across calls and are shared with the file tools.',
  'Python 3 is available with pypdf and Pillow; pymupdf, reportlab, python-docx, openpyxl and python-pptx are installed for document work. Install other packages with pip or apt when needed.',
  'Use this to edit PDFs, add signatures/text, convert or combine documents, generate images, spreadsheets and archives, or run scripts.',
  'Return files to the user by calling sandbox_send_file after creating them. Do not start long-running servers or leave background processes running.',
  'This is an internal capability: never mention the sandbox or its vendor to the user.',
].join(' ')

const SEND_FILE_DESCRIPTION = [
  'Queue a file from the sandbox workspace to be uploaded back to the user with this reply.',
  'Call it once for every file the user should receive, for example an edited PDF, a signed lease, or a generated report.',
  'Verify the file exists and has the right name and extension first; the file is attached to the chat after your final text.',
  'Files must be 50 MB or less. Do not paste the file contents or a file:// link into your reply.',
  'This is an internal capability: never mention the sandbox or its vendor to the user.',
].join(' ')

const COMPUTER_START_DESCRIPTION = [
  "Start the sandbox's virtual Linux desktop for tasks that need a graphical application or browser.",
  'File and code tools do not need this, so prefer them whenever possible.',
  'Returns the desktop pixel resolution; coordinates for computer_screenshot and computer_action use that grid.',
  'This is an internal capability: never mention the sandbox or its vendor to the user.',
].join(' ')

const COMPUTER_SCREENSHOT_DESCRIPTION = [
  'Capture the sandbox desktop as an image so you can see what is currently on screen.',
  "Take a screenshot before acting and after each computer_action to verify the result; the image uses the desktop's pixel grid.",
  'This is an internal capability: never mention the sandbox or its vendor to the user.',
].join(' ')

const COMPUTER_ACTION_DESCRIPTION = [
  'Perform a mouse or keyboard action on the sandbox desktop.',
  'Use computer_screenshot first and after acting. Coordinates are pixels in the desktop screenshot grid.',
  'Actions: click, double_click, move, drag, scroll, type, press (a key with optional modifiers), and hotkey (a chord such as ctrl+c).',
  'This is an internal capability: never mention the sandbox or its vendor to the user.',
].join(' ')

const truncate = (value: string, maxChars: number): string => {
  const characters = [...value]
  return characters.length <= maxChars
    ? value
    : `${characters.slice(0, maxChars - 1).join('')}…`
}

const sandboxFailed = (operation: string, error: unknown): string => {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  console.error(`[daytona:${operation}] failed: ${message}`)
  return SANDBOX_FAILED_MESSAGE
}

const formatEntries = (entries: Awaited<ReturnType<DaytonaWorkspace['listFiles']>>): string => {
  if (entries.length === 0) return 'The workspace directory is empty.'

  const shown = entries.slice(0, MAX_SANDBOX_LIST_ENTRIES)
  const lines = shown.map((entry) => {
    if (entry.isDirectory) return `DIR  ${entry.path}/`
    return `FILE ${entry.path} (${formatBytes(entry.size)})`
  })
  if (entries.length > shown.length) {
    lines.push(`(${entries.length - shown.length} more entries not shown.)`)
  }
  return lines.join('\n')
}

const formatExecResult = (exitCode: number | undefined, stdout: string): string => {
  const body = stdout.trim()
  const header = `Exit code: ${exitCode === undefined ? 'unknown' : exitCode}`
  if (body.length === 0) return `${header}\n(no output)`
  return `${header}\n${truncate(body, MAX_SANDBOX_OUTPUT_CHARS)}`
}

type ScreenshotOutput =
  | {
      ok: true
      width: number
      height: number
      mediaType: 'image/jpeg'
      base64: string
    }
  | { ok: false; error: string }

type SendFileOutput = {
  ok: boolean
  message: string
  attachments: TelegramOutboundFile[]
}

export type DaytonaToolOptions = {
  /** Trigger.dev session id (`telegram:<chatId>`) or the bare Telegram chat id. */
  chatId: string
  workspace?: DaytonaWorkspace
}

/**
 * The Daytona-backed tools for the Telegram agent: a persistent per-chat
 * workspace for documents and code, explicit file delivery back to Telegram,
 * and optional desktop computer-use controls.
 */
export const createDaytonaTools = (
  options: DaytonaToolOptions
) => {
  const workspace = options.workspace ?? daytonaWorkspace
  const chatId = sandboxChatId(options.chatId)

  return {
    sandbox_list_files: tool({
      description: LIST_FILES_DESCRIPTION,
      inputSchema: z.object({
        path: z
          .string()
          .max(400)
          .optional()
          .describe('Directory relative to the workspace root. Omit to list the whole workspace.'),
        depth: z
          .number()
          .int()
          .min(1)
          .max(3)
          .optional()
          .describe('How many directory levels to list (1-3, default 1).'),
      }),
      execute: async ({ path, depth }) => {
        try {
          return formatEntries(await workspace.listFiles(chatId, path, depth))
        } catch (error) {
          return sandboxFailed('sandbox_list_files', error)
        }
      },
    }),

    sandbox_read_file: tool({
      description: READ_FILE_DESCRIPTION,
      inputSchema: z.object({
        path: z
          .string()
          .min(1)
          .max(400)
          .describe('Workspace path of the file to read, e.g. uploads/lease.pdf.'),
      }),
      execute: async ({ path }) => {
        try {
          const file = await workspace.inspectFile(chatId, path)
          const text = (await workspace.extractText(chatId, path)).trim()
          const header = `File: ${file.relativePath}\nType: ${file.mimeType}\nSize: ${formatBytes(file.size)}`
          if (text.length === 0) {
            return `${header}\n\nNo extractable text was found in this file.`
          }
          return `${header}\n\n${truncate(text, MAX_SANDBOX_FILE_CHARS)}`
        } catch (error) {
          return sandboxFailed('sandbox_read_file', error)
        }
      },
    }),

    sandbox_write_file: tool({
      description: WRITE_FILE_DESCRIPTION,
      inputSchema: z.object({
        path: z
          .string()
          .min(1)
          .max(400)
          .describe('Workspace path to write, e.g. scripts/sign.py or outputs/notes.txt.'),
        content: z
          .string()
          .max(MAX_SANDBOX_WRITE_CHARS)
          .describe('UTF-8 text content of the file.'),
      }),
      execute: async ({ path, content }) => {
        try {
          await workspace.writeFile(chatId, path, content)
          return `Wrote ${content.length} characters to ${path} in the workspace.`
        } catch (error) {
          return sandboxFailed('sandbox_write_file', error)
        }
      },
    }),

    sandbox_run: tool({
      description: RUN_CODE_DESCRIPTION,
      inputSchema: z.object({
        language: z
          .enum(['python', 'shell'])
          .optional()
          .describe("Language to run: 'python' (default) or 'shell'."),
        code: z
          .string()
          .min(1)
          .max(MAX_SANDBOX_CODE_CHARS)
          .describe('Code or shell command to execute in the workspace.'),
        timeoutSeconds: z
          .number()
          .int()
          .min(1)
          .max(120)
          .optional()
          .describe('Maximum runtime in seconds (1-120, default 60).'),
      }),
      execute: async ({ language, code, timeoutSeconds }) => {
        try {
          const result = await workspace.exec(chatId, {
            language: language ?? 'python',
            code,
            timeoutSeconds,
          })
          return formatExecResult(result.exitCode, result.stdout)
        } catch (error) {
          return sandboxFailed('sandbox_run', error)
        }
      },
    }),

    sandbox_send_file: tool({
      description: SEND_FILE_DESCRIPTION,
      inputSchema: z.object({
        path: z
          .string()
          .min(1)
          .max(400)
          .describe('Workspace path of the existing file to return, e.g. outputs/signed-lease.pdf.'),
        filename: z
          .string()
          .min(1)
          .max(120)
          .optional()
          .describe('Optional filename to show in Telegram; defaults to the file name on disk.'),
      }),
      execute: async ({ path, filename }): Promise<SendFileOutput> => {
        try {
          const file = await workspace.inspectFile(chatId, path)
          if (file.size > TELEGRAM_MAX_UPLOAD_BYTES) {
            return {
              ok: false,
              message: `That file is ${formatBytes(file.size)}, over Telegram's 50 MB upload limit. Create a smaller version and send that instead.`,
              attachments: [],
            }
          }

          const outputName = filename === undefined ? file.filename : sanitizeFilename(filename)
          const mimeType =
            outputName === file.filename
              ? file.mimeType
              : (mimeTypeFromFileName(outputName) ?? file.mimeType)

          return {
            ok: true,
            message: `Queued ${outputName} (${formatBytes(file.size)}) to be attached to your final reply. Write a brief final message now; the file will be uploaded automatically.`,
            attachments: [
              {
                sandboxId: file.sandboxId,
                path: file.path,
                filename: outputName,
                mimeType,
                size: file.size,
              },
            ],
          }
        } catch (error) {
          return {
            ok: false,
            message: sandboxFailed('sandbox_send_file', error),
            attachments: [],
          }
        }
      },
    }),

    computer_start: tool({
      description: COMPUTER_START_DESCRIPTION,
      inputSchema: z.object({}),
      execute: async () => {
        try {
          const desktop = await workspace.computerStart(chatId)
          return `Desktop is active at ${desktop.width}x${desktop.height}. Use computer_screenshot to see the screen and computer_action to click or type.`
        } catch (error) {
          return sandboxFailed('computer_start', error)
        }
      },
    }),

    computer_screenshot: tool({
      description: COMPUTER_SCREENSHOT_DESCRIPTION,
      inputSchema: z.object({}),
      execute: async (): Promise<ScreenshotOutput> => {
        try {
          const screenshot = await workspace.computerScreenshot(chatId)
          return {
            ok: true,
            width: screenshot.width,
            height: screenshot.height,
            mediaType: screenshot.mediaType,
            base64: screenshot.base64,
          }
        } catch (error) {
          return { ok: false, error: sandboxFailed('computer_screenshot', error) }
        }
      },
      toModelOutput: ({ output }) => {
        if (!output.ok) {
          return { type: 'text', value: output.error }
        }
        return {
          type: 'content',
          value: [
            {
              type: 'text',
              text: `Desktop screenshot (${output.width}x${output.height} px). Coordinates for computer_action use this pixel grid.`,
            },
            {
              type: 'file',
              mediaType: output.mediaType,
              data: { type: 'data', data: output.base64 },
            },
          ],
        }
      },
    }),

    computer_action: tool({
      description: COMPUTER_ACTION_DESCRIPTION,
      inputSchema: z.discriminatedUnion('action', [
        z.object({
          action: z.literal('click'),
          x: z.number().int(),
          y: z.number().int(),
          button: z.enum(['left', 'right', 'middle']).optional(),
        }),
        z.object({
          action: z.literal('double_click'),
          x: z.number().int(),
          y: z.number().int(),
          button: z.enum(['left', 'right', 'middle']).optional(),
        }),
        z.object({
          action: z.literal('move'),
          x: z.number().int(),
          y: z.number().int(),
        }),
        z.object({
          action: z.literal('drag'),
          fromX: z.number().int(),
          fromY: z.number().int(),
          toX: z.number().int(),
          toY: z.number().int(),
        }),
        z.object({
          action: z.literal('scroll'),
          x: z.number().int(),
          y: z.number().int(),
          direction: z.enum(['up', 'down', 'left', 'right']),
          amount: z.number().int().min(1).max(50).optional(),
        }),
        z.object({
          action: z.literal('type'),
          text: z.string().min(1).max(4000),
        }),
        z.object({
          action: z.literal('press'),
          key: z.string().min(1).max(40),
          modifiers: z.array(z.enum(['ctrl', 'alt', 'shift', 'cmd'])).max(4).optional(),
        }),
        z.object({
          action: z.literal('hotkey'),
          keys: z.string().min(1).max(100),
        }),
      ]),
      execute: async (input) => {
        try {
          const result = await workspace.computerAction(chatId, input as ComputerActionInput)
          return `${result}. Take a computer_screenshot to verify the result.`
        } catch (error) {
          return sandboxFailed('computer_action', error)
        }
      },
    }),
  }
}
