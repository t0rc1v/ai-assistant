import { posix } from 'node:path'
import { Daytona } from '@daytona/sdk'
import type { Sandbox } from '@daytona/sdk/v0'
import { getDaytonaApiKey } from '../config.js'
import { mimeTypeFromFileName, sanitizeFilename } from '../telegram/files.js'

/** Where every per-chat sandbox keeps the files the agent works on. */
export const SANDBOX_WORKSPACE = '/home/daytona/workspace'
export const SANDBOX_UPLOADS = posix.join(SANDBOX_WORKSPACE, 'uploads')
export const SANDBOX_OUTPUTS = posix.join(SANDBOX_WORKSPACE, 'outputs')

const SANDBOX_APP_LABEL = 'ai-assistant-telegram'
const SANDBOX_CHAT_LABEL = 'telegram-chat-id'

const SANDBOX_CREATE_TIMEOUT_SECONDS = 90
const SANDBOX_START_TIMEOUT_SECONDS = 60
const SANDBOX_AUTO_STOP_MINUTES = 15
const SANDBOX_AUTO_ARCHIVE_MINUTES = 180
const SANDBOX_AUTO_DELETE_MINUTES = 24 * 60

export type ExecLanguage = 'python' | 'shell'

export type ExecInput = {
  language: ExecLanguage
  code: string
  timeoutSeconds?: number
}

export type ExecResult = {
  exitCode: number | undefined
  stdout: string
}

export type WorkspaceEntry = {
  name: string
  path: string
  isDirectory: boolean
  size: number
}

export type WorkspaceFile = {
  sandboxId: string
  /** Absolute path inside the sandbox. */
  path: string
  /** Path relative to the workspace root, as shown to the model. */
  relativePath: string
  filename: string
  mimeType: string
  size: number
}

export type ComputerActionInput =
  | { action: 'click'; x: number; y: number; button?: 'left' | 'right' | 'middle' }
  | { action: 'double_click'; x: number; y: number; button?: 'left' | 'right' | 'middle' }
  | { action: 'move'; x: number; y: number }
  | { action: 'drag'; fromX: number; fromY: number; toX: number; toY: number }
  | {
      action: 'scroll'
      x: number
      y: number
      direction: 'up' | 'down' | 'left' | 'right'
      amount?: number
    }
  | { action: 'type'; text: string }
  | { action: 'press'; key: string; modifiers?: Array<'ctrl' | 'alt' | 'shift' | 'cmd'> }
  | { action: 'hotkey'; keys: string }

export type ComputerScreenshot = {
  base64: string
  mediaType: 'image/jpeg'
  width: number
  height: number
  sizeBytes?: number
}

export type DesktopInfo = {
  status: string
  width: number
  height: number
}

/**
 * The sandbox operations the agent tools and Telegram channel need. Kept as
 * an interface so tests can use a fast in-memory fake without Daytona.
 */
export interface DaytonaWorkspace {
  ensureSandbox(chatId: string): Promise<{ id: string }>
  listFiles(chatId: string, path?: string, depth?: number): Promise<WorkspaceEntry[]>
  readFile(chatId: string, path: string): Promise<Uint8Array>
  writeFile(chatId: string, path: string, data: Uint8Array | string): Promise<void>
  exec(chatId: string, input: ExecInput): Promise<ExecResult>
  stageUpload(chatId: string, filename: string, data: Uint8Array): Promise<{ path: string }>
  inspectFile(chatId: string, path: string): Promise<WorkspaceFile>
  extractText(chatId: string, path: string): Promise<string>
  downloadArtifact(sandboxId: string, path: string): Promise<Uint8Array>
  computerStart(chatId: string): Promise<DesktopInfo>
  computerScreenshot(chatId: string): Promise<ComputerScreenshot>
  computerAction(chatId: string, input: ComputerActionInput): Promise<string>
}

/** Resolve a model-supplied path to an absolute path inside the workspace. */
export const resolveWorkspacePath = (input?: string): string => {
  const raw = (input ?? '').trim()
  if (raw.includes('\0')) throw new Error('Invalid path')

  const candidate =
    raw.length === 0
      ? SANDBOX_WORKSPACE
      : posix.isAbsolute(raw)
        ? posix.normalize(raw)
        : posix.normalize(posix.join(SANDBOX_WORKSPACE, raw))

  if (candidate !== SANDBOX_WORKSPACE && !candidate.startsWith(`${SANDBOX_WORKSPACE}/`)) {
    throw new Error(`Path must stay inside the workspace (${SANDBOX_WORKSPACE})`)
  }

  return candidate
}

const workspaceRelativePath = (absolutePath: string): string => {
  const normalized = posix.normalize(absolutePath)
  if (normalized === SANDBOX_WORKSPACE) return '.'
  if (normalized.startsWith(`${SANDBOX_WORKSPACE}/`)) {
    return normalized.slice(SANDBOX_WORKSPACE.length + 1)
  }
  return normalized.replace(/^\.\//, '')
}

const shellQuote = (value: string): string => `'${value.replace(/'/g, "'\\''")}'`

const clampInteger = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, Math.trunc(value)))

/**
 * The stable sandbox owner id in a Trigger.dev session id. Linked Telegram
 * sessions are `telegram:<clerkUserId>`; the legacy `telegram:<chatId>` form
 * remains supported during cutover, and `clerk:<userId>` is accepted too.
 */
export const sandboxChatId = (sessionOrChatId: string): string => {
  for (const prefix of ['clerk:', 'telegram:']) {
    if (sessionOrChatId.startsWith(prefix)) {
      return sessionOrChatId.slice(prefix.length)
    }
  }
  return sessionOrChatId
}

const textExtractionScript = (absolutePath: string): string => {
  const encodedPath = Buffer.from(absolutePath, 'utf8').toString('base64')
  return `
import base64
import sys
from pathlib import Path

path = Path(base64.b64decode(${JSON.stringify(encodedPath)}).decode("utf-8"))
extension = path.suffix.lower()

def emit(text_value):
    sys.stdout.write(text_value or "")

if extension == ".pdf":
    try:
        import pymupdf
        with pymupdf.open(path) as document:
            emit("\\n\\n".join(page.get_text("text") for page in document))
    except Exception:
        from pypdf import PdfReader
        reader = PdfReader(str(path))
        emit("\\n\\n".join((page.extract_text() or "") for page in reader.pages))
elif extension == ".docx":
    import docx
    document = docx.Document(str(path))
    chunks = [paragraph.text for paragraph in document.paragraphs if paragraph.text and paragraph.text.strip()]
    for table in document.tables:
        for row in table.rows:
            cells = [cell.text.strip() for cell in row.cells]
            if any(cells):
                chunks.append("\\t".join(cells))
    emit("\\n".join(chunks))
elif extension in (".xlsx", ".xlsm"):
    import openpyxl
    workbook = openpyxl.load_workbook(str(path), data_only=True, read_only=True)
    chunks = []
    for sheet in workbook.worksheets:
        chunks.append("## Sheet: " + sheet.title)
        for row in sheet.iter_rows(values_only=True):
            if any(value is not None for value in row):
                chunks.append("\\t".join("" if value is None else str(value) for value in row))
    emit("\\n".join(chunks))
elif extension == ".pptx":
    from pptx import Presentation
    presentation = Presentation(str(path))
    chunks = []
    for index, slide in enumerate(presentation.slides, 1):
        chunks.append("## Slide " + str(index))
        for shape in slide.shapes:
            if hasattr(shape, "text") and shape.text:
                chunks.append(shape.text)
    emit("\\n".join(chunks))
elif extension in (
    ".txt", ".md", ".csv", ".tsv", ".json", ".xml", ".yaml", ".yml",
    ".html", ".htm", ".rtf", ".log",
):
    emit(path.read_text(encoding="utf-8", errors="replace"))
else:
    try:
        candidate = path.read_text(encoding="utf-8")
        if "\\x00" not in candidate:
            emit(candidate)
    except Exception:
        pass
`
}

export type DaytonaWorkspaceOptions = {
  /** Lazy client factory; tests can supply a fake or a preconfigured client. */
  getClient?: () => Daytona
}

export class DaytonaWorkspaces implements DaytonaWorkspace {
  readonly #getClient: () => Daytona
  #client: Daytona | undefined
  readonly #sandboxes = new Map<string, Promise<Sandbox>>()
  readonly #prewarm = new Map<string, Promise<void>>()
  readonly #desktops = new Map<string, Promise<DesktopInfo>>()

  constructor(options: DaytonaWorkspaceOptions = {}) {
    this.#getClient =
      options.getClient ?? (() => new Daytona({ apiKey: getDaytonaApiKey() }))
  }

  #clientInstance(): Daytona {
    this.#client ??= this.#getClient()
    return this.#client
  }

  #getSandbox(chatId: string): Promise<Sandbox> {
    const key = sandboxChatId(chatId)
    let pending = this.#sandboxes.get(key)
    if (!pending) {
      pending = this.#resolveSandbox(key).catch((error: unknown) => {
        this.#sandboxes.delete(key)
        throw error
      })
      this.#sandboxes.set(key, pending)
    }

    return pending.then(async (sandbox) => {
      try {
        // A sandbox that sat idle may have auto-stopped (or expired) since the
        // last turn. Refresh its state and wake it before touching the toolbox.
        await sandbox.refreshData()
        if (sandbox.state !== 'started') {
          await sandbox.start(SANDBOX_START_TIMEOUT_SECONDS)
          this.#desktops.delete(sandbox.id)
          await this.#prepareWorkspace(sandbox)
        }
        return sandbox
      } catch (error) {
        this.#sandboxes.delete(key)
        const fresh = await this.#resolveSandbox(key)
        this.#sandboxes.set(key, Promise.resolve(fresh))
        return fresh
      }
    })
  }

  async #findSandbox(chatId: string): Promise<Sandbox | undefined> {
    const candidates: Sandbox[] = []
    for await (const sandbox of this.#clientInstance().v0.list({
      labels: { [SANDBOX_APP_LABEL]: '1', [SANDBOX_CHAT_LABEL]: chatId },
    })) {
      const state = String(sandbox.state ?? '').toLowerCase()
      if (state === 'destroyed' || state === 'error' || state === 'deleting') continue
      candidates.push(sandbox)
    }
    return (
      candidates.find((sandbox) => sandbox.state === 'started') ?? candidates[0]
    )
  }

  async #prepareWorkspace(sandbox: Sandbox): Promise<void> {
    const result = await sandbox.process.executeCommand(
      `mkdir -p -- ${shellQuote(SANDBOX_UPLOADS)} ${shellQuote(SANDBOX_OUTPUTS)}`,
      undefined,
      undefined,
      20
    )
    if (result.exitCode !== 0) {
      throw new Error('Could not prepare the sandbox workspace')
    }
  }

  #schedulePrewarm(sandbox: Sandbox): void {
    if (this.#prewarm.has(sandbox.id)) return

    const pending = sandbox.process
      .executeCommand(
        [
          'python3 -c "import pymupdf, reportlab, docx, openpyxl, pptx" >/dev/null 2>&1 ||',
          'pip3 install --quiet --disable-pip-version-check pymupdf reportlab python-docx openpyxl python-pptx',
        ].join(' '),
        SANDBOX_WORKSPACE,
        undefined,
        180
      )
      .then((result) => {
        if (result.exitCode !== 0) {
          console.warn(
            `[daytona] document-tool prewarm exited with code ${String(result.exitCode)}`
          )
        }
      })
      .catch((error: unknown) => {
        console.warn(
          `[daytona] document-tool prewarm failed: ${
            error instanceof Error ? error.message : String(error)
          }`
        )
      })

    this.#prewarm.set(sandbox.id, pending)
  }

  async #resolveSandbox(chatId: string): Promise<Sandbox> {
    const client = this.#clientInstance()

    let existing: Sandbox | undefined
    try {
      existing = await this.#findSandbox(chatId)
    } catch (error) {
      console.warn(
        `[daytona] could not look up a sandbox: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }

    if (existing) {
      try {
        if (existing.state !== 'started') {
          await existing.start(SANDBOX_START_TIMEOUT_SECONDS)
        }
        await this.#prepareWorkspace(existing)
        this.#schedulePrewarm(existing)
        return existing
      } catch (error) {
        console.warn(
          `[daytona] existing sandbox could not be reused: ${
            error instanceof Error ? error.message : String(error)
          }`
        )
      }
    }

    const sandbox = await client.v0.create(
      {
        language: 'python',
        labels: { [SANDBOX_APP_LABEL]: '1', [SANDBOX_CHAT_LABEL]: chatId },
        autoStopInterval: SANDBOX_AUTO_STOP_MINUTES,
        autoArchiveInterval: SANDBOX_AUTO_ARCHIVE_MINUTES,
        autoDeleteInterval: SANDBOX_AUTO_DELETE_MINUTES,
      },
      { timeout: SANDBOX_CREATE_TIMEOUT_SECONDS }
    )

    await this.#prepareWorkspace(sandbox)
    this.#schedulePrewarm(sandbox)
    return sandbox
  }

  async ensureSandbox(chatId: string): Promise<{ id: string }> {
    const sandbox = await this.#getSandbox(chatId)
    return { id: sandbox.id }
  }

  async listFiles(chatId: string, path?: string, depth = 1): Promise<WorkspaceEntry[]> {
    const sandbox = await this.#getSandbox(chatId)
    const absolutePath = resolveWorkspacePath(path)
    const entries = await sandbox.fs.listFiles(absolutePath, {
      depth: clampInteger(depth, 1, 3),
    })

    return entries.map((entry) => {
      const entryPath = entry.path ?? posix.join(absolutePath, entry.name)
      return {
        name: entry.name,
        path: workspaceRelativePath(entryPath),
        isDirectory: entry.isDir,
        size: entry.size,
      }
    })
  }

  async readFile(chatId: string, path: string): Promise<Uint8Array> {
    const sandbox = await this.#getSandbox(chatId)
    const bytes = await sandbox.fs.downloadFile(resolveWorkspacePath(path))
    return new Uint8Array(bytes)
  }

  async writeFile(
    chatId: string,
    path: string,
    data: Uint8Array | string
  ): Promise<void> {
    const sandbox = await this.#getSandbox(chatId)
    const absolutePath = resolveWorkspacePath(path)
    const directory = posix.dirname(absolutePath)
    const prepared = await sandbox.process.executeCommand(
      `mkdir -p -- ${shellQuote(directory)}`,
      SANDBOX_WORKSPACE,
      undefined,
      20
    )
    if (prepared.exitCode !== 0) {
      throw new Error('Could not create the target directory in the sandbox')
    }

    const buffer =
      typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data)
    await sandbox.fs.uploadFile(buffer, absolutePath)
  }

  async exec(chatId: string, input: ExecInput): Promise<ExecResult> {
    const sandbox = await this.#getSandbox(chatId)
    const timeout = clampInteger(input.timeoutSeconds ?? 60, 1, 120)

    if (input.language === 'python') {
      const prewarm = this.#prewarm.get(sandbox.id)
      if (prewarm) await prewarm

      const encoded = Buffer.from(input.code, 'utf8').toString('base64')
      const command = `python3 -c ${shellQuote(
        `import base64; exec(compile(base64.b64decode("${encoded}"), "<sandbox>", "exec"))`
      )}`
      const result = await sandbox.process.executeCommand(
        command,
        SANDBOX_WORKSPACE,
        undefined,
        timeout
      )
      return {
        exitCode: result.exitCode,
        stdout: result.result ?? '',
      }
    }

    const result = await sandbox.process.executeCommand(
      input.code,
      SANDBOX_WORKSPACE,
      undefined,
      timeout
    )
    return {
      exitCode: result.exitCode,
      stdout: result.result ?? '',
    }
  }

  async stageUpload(
    chatId: string,
    filename: string,
    data: Uint8Array
  ): Promise<{ path: string }> {
    const safeName = sanitizeFilename(filename)
    const path = posix.join('uploads', safeName)
    await this.writeFile(chatId, path, data)
    return { path }
  }

  async inspectFile(chatId: string, path: string): Promise<WorkspaceFile> {
    const sandbox = await this.#getSandbox(chatId)
    const absolutePath = resolveWorkspacePath(path)
    const result = await sandbox.process.executeCommand(
      `test -f ${shellQuote(absolutePath)} && stat -c '%s' -- ${shellQuote(absolutePath)}`,
      SANDBOX_WORKSPACE,
      undefined,
      20
    )
    if (result.exitCode !== 0) {
      throw new Error(`File not found in the workspace: ${workspaceRelativePath(absolutePath)}`)
    }

    const size = Number.parseInt((result.result ?? '').trim(), 10)
    if (!Number.isFinite(size) || size < 0) {
      throw new Error('Could not read the file size from the sandbox')
    }

    const filename = posix.basename(absolutePath)
    return {
      sandboxId: sandbox.id,
      path: absolutePath,
      relativePath: workspaceRelativePath(absolutePath),
      filename,
      mimeType: mimeTypeFromFileName(filename) ?? 'application/octet-stream',
      size,
    }
  }

  async extractText(chatId: string, path: string): Promise<string> {
    const absolutePath = resolveWorkspacePath(path)
    const result = await this.exec(chatId, {
      language: 'python',
      code: textExtractionScript(absolutePath),
      timeoutSeconds: 60,
    })

    if (result.exitCode !== 0) {
      throw new Error(`Text extraction exited with code ${String(result.exitCode)}`)
    }
    return result.stdout.trim()
  }

  async downloadArtifact(sandboxId: string, path: string): Promise<Uint8Array> {
    const client = this.#clientInstance()
    const sandbox = await client.v0.get(sandboxId)
    if (sandbox.state !== 'started') {
      await sandbox.start(SANDBOX_START_TIMEOUT_SECONDS)
    }
    const absolutePath = resolveWorkspacePath(path)
    const bytes = await sandbox.fs.downloadFile(absolutePath)
    return new Uint8Array(bytes)
  }

  #desktop(sandbox: Sandbox): Promise<DesktopInfo> {
    let pending = this.#desktops.get(sandbox.id)
    if (!pending) {
      pending = (async () => {
        const status = await sandbox.computerUse.getStatus().catch(() => undefined)
        if (status?.status !== 'active') {
          await sandbox.computerUse.start()
        }
        const info = await sandbox.computerUse.display.getInfo().catch(() => undefined)
        const display =
          info?.displays?.find((candidate) => candidate.isActive) ?? info?.displays?.[0]
        return {
          status: 'active',
          width: display?.width ?? 1024,
          height: display?.height ?? 768,
        }
      })().catch((error: unknown) => {
        this.#desktops.delete(sandbox.id)
        throw error
      })
      this.#desktops.set(sandbox.id, pending)
    }
    return pending
  }

  async computerStart(chatId: string): Promise<DesktopInfo> {
    const sandbox = await this.#getSandbox(chatId)
    return this.#desktop(sandbox)
  }

  async computerScreenshot(chatId: string): Promise<ComputerScreenshot> {
    const sandbox = await this.#getSandbox(chatId)
    const desktop = await this.#desktop(sandbox)
    const screenshot = await sandbox.computerUse.screenshot.takeCompressed({
      format: 'jpeg',
      quality: 70,
      showCursor: true,
    })
    if (!screenshot.screenshot) {
      throw new Error('The sandbox did not return a screenshot')
    }
    return {
      base64: screenshot.screenshot,
      mediaType: 'image/jpeg',
      width: desktop.width,
      height: desktop.height,
      ...(screenshot.sizeBytes === undefined ? {} : { sizeBytes: screenshot.sizeBytes }),
    }
  }

  async computerAction(chatId: string, input: ComputerActionInput): Promise<string> {
    const sandbox = await this.#getSandbox(chatId)
    await this.#desktop(sandbox)
    const computer = sandbox.computerUse

    switch (input.action) {
      case 'click':
        await computer.mouse.click(input.x, input.y, input.button ?? 'left')
        return `Clicked at (${input.x}, ${input.y})`
      case 'double_click':
        await computer.mouse.click(input.x, input.y, input.button ?? 'left', true)
        return `Double-clicked at (${input.x}, ${input.y})`
      case 'move':
        await computer.mouse.move(input.x, input.y)
        return `Moved the pointer to (${input.x}, ${input.y})`
      case 'drag':
        await computer.mouse.drag(input.fromX, input.fromY, input.toX, input.toY)
        return `Dragged from (${input.fromX}, ${input.fromY}) to (${input.toX}, ${input.toY})`
      case 'scroll':
        await computer.mouse.scroll(input.x, input.y, input.direction, input.amount ?? 1)
        return `Scrolled ${input.direction} at (${input.x}, ${input.y})`
      case 'type':
        await computer.keyboard.type(input.text)
        return `Typed ${input.text.length} characters`
      case 'press':
        await computer.keyboard.press(input.key, input.modifiers ?? [])
        return `Pressed ${input.key}`
      case 'hotkey':
        await computer.keyboard.hotkey(input.keys)
        return `Pressed ${input.keys}`
    }
  }
}

/** One shared workspace service for the worker process. */
export const daytonaWorkspace = new DaytonaWorkspaces()
