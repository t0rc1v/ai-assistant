# ai-assistant

A [Hono](https://hono.dev) app on Node.js, including a simple Telegram echo bot
webhook.

## Run

```bash
pnpm install
pnpm dev
```

Open http://localhost:3000.

## Telegram echo bot

`POST /telegram/webhook` receives Telegram updates, verifies the
`X-Telegram-Bot-Api-Secret-Token` header, and echoes the message back to the
same chat:

- text messages and media captions are sent back as text (`sendMessage`),
- stickers, photos, voice notes and other content are copied back as-is
  (`copyMessage`),
- each reply quotes the message it echoes.

### Environment

| Variable                  | Required | Description                                                       |
| ------------------------- | -------- | ----------------------------------------------------------------- |
| `TELEGRAM_BOT_TOKEN`      | yes      | Token from [@BotFather](https://t.me/BotFather)                   |
| `TELEGRAM_WEBHOOK_SECRET` | yes      | 1–256 chars of `A-Z a-z 0-9 _ -`; sent by Telegram on every call  |
| `TELEGRAM_API_BASE_URL`   | no       | Defaults to `https://api.telegram.org`                            |

`.env` is loaded automatically. Existing process environment variables win over
the file.

### Register the webhook

Telegram needs a public HTTPS URL on port 443, 80, 88 or 8443, so expose the
local server with a tunnel first (for example `cloudflared tunnel --url
http://localhost:3000`). Then:

```bash
pnpm telegram:webhook set https://your-public-host/telegram/webhook
pnpm telegram:webhook info
pnpm telegram:webhook delete
```

`set` passes `TELEGRAM_WEBHOOK_SECRET` to Telegram as `secret_token`, so every
update arrives with the matching header. The bot only accepts updates carrying
that header (constant-time comparison) and answers `401` otherwise.

Send the bot any message on Telegram and it replies with the same content.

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
| POST   | `/telegram/webhook`      | Telegram webhook (echo bot)       |

## Tests

```bash
pnpm test:api       # route regression suite (in-process, no server)
pnpm test:telegram  # webhook unit tests with a fake Bot API
pnpm typecheck
```
