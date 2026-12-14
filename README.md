# ai-assistant

A [Hono](https://hono.dev) app on Node.js and a Trigger.dev Telegram chat agent.
The bot answers through the [AI SDK](https://ai-sdk.dev) and
[Vercel AI Gateway](https://vercel.com/docs/ai-gateway), and can look up live web
data with [Firecrawl](https://www.firecrawl.dev) when a question needs current
information. It can also work with files in a per-chat
[Daytona](https://www.daytona.com) sandbox: users can upload documents, images,
audio or video, and the agent can inspect, edit, generate, and return files
through Telegram.

## Run

```bash
pnpm install
pnpm dev
```

Open http://localhost:3000.

## Telegram AI bot

The bot is a durable Trigger.dev `chat.agent` declared in
`src/trigger/telegram-agent.ts` and reached through a Trigger.dev hosted webhook
(`src/trigger/telegram.ts`). The Hono app does not serve a Telegram route.

- Each Telegram chat maps to one durable session (`telegram:{event.message.chat.id}`)
  and keeps its history in Trigger.dev's `defaultStorage`.
- A message's text, caption, or attachment becomes a turn of the agent. Text
  replies are posted as plain text, quoting the triggering message
  (`src/telegram/api.ts`, `src/telegram/reply.ts`). Private-chat messages with
  neither text nor a supported attachment get a short notice instead of a model
  call.
- Telegram documents, photos, audio, voice, video, video notes, and animations
  are accepted. The channel's `download` hook fetches them with the bot token
  (`getFile` + file URL) and stages them in the chat's sandbox workspace under
  `uploads/`; native formats (images, PDF, audio, video, text) also reach the
  model as file parts. Office documents are converted to text before the model
  call. Telegram's cloud Bot API limits bot downloads to 20 MB per file.
- To return a file, the agent calls `sandbox_send_file`; the channel egress
  uploads each queued file with `sendDocument` after the reply text (up to 50 MB
  per file). The original chat message is quoted on the first text message, or
  on the first file when there is no text.
- The agent has Firecrawl-backed live lookup tools (`src/tools/firecrawl.ts`).
  `web_search` returns web results plus matching structured-data tools,
  `run_data_tool` runs one of those tools, and `read_page` reads a web page. The
  instructions in `src/trigger/telegram-agent.ts` tell the model to reach for
  them for current, local, or live questions even when the customer does not
  mention a tool, and never to expose Firecrawl or Alexandria in chat.
- The agent also has Daytona-backed sandbox tools (`src/tools/daytona.ts`):
  `sandbox_list_files`, `sandbox_read_file`, `sandbox_write_file`,
  `sandbox_run` (Python or shell), and `sandbox_send_file`. The sandbox is
  created lazily per Telegram chat with Python 3, pypdf/Pillow, and
  pymupdf/reportlab/python-docx/openpyxl/python-pptx installed for document
  work. It auto-stops after 15 minutes idle and is deleted a day after staying
  stopped. The workspace is persistent across turns while the sandbox exists,
  at `/home/daytona/workspace`, with uploads under `uploads/`.
- Optional desktop computer-use tools (`computer_start`, `computer_screenshot`,
  `computer_action`) let the agent drive a virtual Linux desktop when a task
  truly needs a GUI. Screenshots are returned to the model as images and
  actions use the screenshot's pixel grid (default 1024x768).

### Environment

| Variable                           | Required | Description                                                                                      |
| ---------------------------------- | -------- | ------------------------------------------------------------------------------------------------ |
| `TELEGRAM_BOT_TOKEN`               | yes      | Token from [@BotFather](https://t.me/BotFather)                                                  |
| `TRIGGER_TELEGRAM_WEBHOOK_SECRET`  | yes      | The Trigger.dev `telegram` endpoint's signing secret, also registered with Telegram as `secret_token` |
| `AI_GATEWAY_API_KEY`               | yes      | AI Gateway API key, from the [Vercel dashboard](https://vercel.com/d?to=%2F%5Bteam%5D%2F~%2Fai-gateway%2Fapi-keys) |
| `FIRECRAWL_API_KEY`                | yes      | Firecrawl API key for the agent's live lookup tools ([get a key](https://www.firecrawl.dev/app/api-keys)) |
| `DAYTONA_API_KEY`                  | yes      | Daytona API key for the agent's per-chat sandbox ([get a key](https://app.daytona.com/dashboard/keys)) |
| `AI_MODEL`                         | no       | Gateway model slug, default `openai/gpt-5.4-nano`                                                |
| `TELEGRAM_API_BASE_URL`            | no       | Defaults to `https://api.telegram.org`                                                           |
| `FIRECRAWL_API_URL`                | no       | Defaults to `https://api.firecrawl.dev`; set only for a custom Firecrawl API deployment          |
| `TRIGGER_SECRET_KEY`               | no       | Local Trigger.dev CLI key (`tr_dev_...`) for `npx trigger.dev@latest dev`; never deploy it       |

`.env` is loaded automatically. Existing process environment variables win over
the file.

`npx trigger.dev@latest dev` reads `.env` for the local worker. Deployed
Trigger.dev environments need the bot variables (including
`FIRECRAWL_API_KEY` and `DAYTONA_API_KEY`) on the Environment Variables page. The CLI key
`TRIGGER_SECRET_KEY` is local only and must never be synced to Railway or another
deployment; see `AGENTS.md`.

The default model is available on the Gateway free tier and costs about $0.20
per million input tokens and $1.25 per million output tokens; pick another
`provider/model` slug from https://ai-gateway.vercel.sh/v1/models to change it.
Some models in the catalog require paid Gateway credits even on a free-tier
account, so verify free-tier access before switching.

The lookup tools are bounded (at most four web pages and four data-tool
contracts per search, and clipped page/data payloads) so a chat turn stays
within Telegram's length and the run's timeout. They require
`FIRECRAWL_API_KEY`; without it, lookups fail gracefully with a server-side log
and the customer gets a brief reply that the latest details could not be
confirmed rather than an internal error.

### Register the webhook

Telegram needs a public HTTPS URL on port 443, 80, 88 or 8443. Use the `telegram`
endpoint's Webhook URL from the Trigger.dev dashboard (Webhooks → telegram), not
the Hono app's origin. Then:

```bash
pnpm telegram:webhook set https://your-trigger-endpoint-url
pnpm telegram:webhook info
pnpm telegram:webhook delete
```

`set` passes `TRIGGER_TELEGRAM_WEBHOOK_SECRET` to Telegram as `secret_token`, so
every update arrives with the matching header. The Trigger.dev endpoint checks
that header (constant-time comparison) before routing the update to the agent.

Send the bot any message on Telegram and it answers with a generated reply.
You can also send a document (for example a PDF) with an instruction such as
"add mock signatures to this lease and return the PDF"; the bot edits it in the
sandbox and sends the resulting file back. No extra Telegram update types are
needed: the webhook already registers `message`, which covers text, photos, and
documents.

## API

| Method | Path                     | Description                       |
| ------ | ------------------------ | --------------------------------- |
| GET    | `/`                      | Service info                      |
| GET    | `/api/health`            | Health check                      |
| GET    | `/api/models`            | Available models                  |
| GET    | `/api/conversations`     | List conversations                |
| POST   | `/api/conversations`     | Create a conversation             |
| GET    | `/api/conversations/:id` | Get a conversation                |
| DELETE | `/api/conversations/:id` | Delete a conversation             |
| GET    | `/api/conversations/:id/messages` | List messages            |
| POST   | `/api/conversations/:id/messages` | Append a message         |

## Tests

```bash
pnpm test:api       # route regression suite (in-process, no server)
pnpm test:telegram  # webhook unit tests with a fake Bot API
pnpm test:daytona   # sandbox tool and attachment unit tests with a fake workspace
pnpm test:firecrawl # lookup tool and agent-instruction tests (fake Firecrawl client, no network)
pnpm typecheck
```
