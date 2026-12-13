# ai-assistant

A [Hono](https://hono.dev) app on Node.js, including a Telegram bot webhook that
answers messages with an AI-generated reply from the
[Vercel AI Gateway](https://vercel.com/docs/ai-gateway) via the
[AI SDK](https://ai-sdk.dev).

## Run

```bash
pnpm install
pnpm dev
```

Open http://localhost:3000.

## Telegram AI bot

`POST /telegram/webhook` receives Telegram updates, verifies the
`X-Telegram-Bot-Api-Secret-Token` header, and answers in the same chat:

- the message text (or the caption of a photo, video, ...) is sent to the model
  named by `AI_MODEL`, through the AI Gateway, with `generateText` from the AI
  SDK,
- the generated text is sent back with `sendMessage` and quotes the message it
  answers, as plain text with no Markdown rendering,
- content without text or a caption (stickers, voice notes, ...) gets a short
  notice instead of a model call,
- if generation fails, the bot apologizes rather than leaving the message
  unanswered; the failure is logged with the update id.

Replies are single-turn: the bot does not store conversation history. The
user's message text leaves the server and goes to the AI Gateway and the model
provider behind it.

### Environment

| Variable                  | Required | Description                                                       |
| ------------------------- | -------- | ----------------------------------------------------------------- |
| `TELEGRAM_BOT_TOKEN`      | yes      | Token from [@BotFather](https://t.me/BotFather)                   |
| `TELEGRAM_WEBHOOK_SECRET` | yes      | 1–256 chars of `A-Z a-z 0-9 _ -`; sent by Telegram on every call  |
| `AI_GATEWAY_API_KEY`      | yes      | AI Gateway API key, from the [Vercel dashboard](https://vercel.com/d?to=%2F%5Bteam%5D%2F~%2Fai-gateway%2Fapi-keys) |
| `AI_MODEL`                | no       | Gateway model slug, default `google/gemini-2.5-flash-lite`        |
| `TELEGRAM_API_BASE_URL`   | no       | Defaults to `https://api.telegram.org`                            |

`.env` is loaded automatically. Existing process environment variables win over
the file.

The default model is one of the cheapest in the Gateway catalog (about $0.10
per million input tokens and $0.40 per million output tokens); pick another
`provider/model` slug from https://ai-gateway.vercel.sh/v1/models to change it.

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

Send the bot any message on Telegram and it answers with a generated reply.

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
| POST   | `/telegram/webhook`      | Telegram webhook (AI replies)     |

## Tests

```bash
pnpm test:api       # route regression suite (in-process, no server)
pnpm test:telegram  # webhook unit tests with a fake Bot API and fake model
pnpm typecheck
```
