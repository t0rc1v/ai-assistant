# AGENTS.md

A [Hono](https://hono.dev) app running on Node.js. The Hono app is `src/app.ts` (default export); `src/index.ts` serves it with `@hono/node-server` on port 3000.

## Run

The commands below are written for npm. If the project has a `pnpm-lock.yaml`, `yarn.lock`, or `bun.lock`, use that package manager instead.

- `npm install`
- `npm run dev` starts the server with tsx in watch mode. It is for humans; do not start it to check your work.
- `npm run build` compiles with tsc to `dist/`; `npm start` runs it.

`tsconfig.json` typechecks every source file, including the root-level
`trigger.config.ts`, so it cannot pin `rootDir`/`outDir`. `tsconfig.build.json`
adds those back and limits the emit to `src/`, which is what `npm run build` uses.

## Background tasks (Trigger.dev)

Background tasks live in `src/trigger/` and are configured by `trigger.config.ts`
(project `proj_gkofiikwjjdvsmldidnm`, `dirs: ["./src/trigger"]`, `maxDuration: 300`).
The CLI is not a project dependency, so run it from the project root:

- `npx trigger.dev@latest login` — authenticate once (opens a browser).
- `npx trigger.dev@latest dev` — run the development worker; it needs
  `TRIGGER_SECRET_KEY` (dev key, `tr_dev_...`) in `.env`. That key is local only;
  never sync it to Railway (see "Railway deployment" below).

Import everything from `@trigger.dev/sdk` (never `@trigger.dev/sdk/v3`), export
every task including subtasks, use the built-in `fetch`, and never wrap `wait.*`,
`triggerAndWait` or `batchTriggerAndWait` in `Promise.all`. Keep
`@trigger.dev/sdk` and `@trigger.dev/build` pinned to the same exact version, or
the CLI refuses to start.

The Trigger.dev MCP server is wired into this Harness profile by the local bundle
in `.dsh-bundles/trigger-mcp/`: its tools appear as `mcp__trigger__*` and load on
demand via `mcp__trigger__load_tools`. It pins the CLI to 4.9.7 and points at
this project; environment-scoped calls default to `dev` but can target
`staging`, `preview` or `prod`, so name the environment you mean. The Trigger.dev
agent skills live in `.agents/skills/trigger-*` and are announced by the marked
block at the end of this file; load one before changing task code.

## Telegram AI bot

The bot is a Trigger.dev `chat.agent` reached through a Trigger.dev hosted
webhook; the Hono app has no Telegram route any more (`POST /telegram/webhook`
is gone).

- `src/trigger/telegram.ts` declares the `telegram` webhook endpoint
  (`webhooks.custom` with a `shared-secret` header check on
  `X-Telegram-Bot-Api-Secret-Token`, deduplicated on `update_id`), plus its two
  subscribers: a `chat.channels.custom` connector that turns each message into a
  turn of the agent (`TEXT_UPDATE_FILTER`), and a `webhook()` task that answers
  a private chat's messages with no text to answer (`NO_TEXT_UPDATE_FILTER`,
  which leaves groups alone so service messages stay silent). One endpoint means
  Telegram needs one URL.
- `src/trigger/telegram-agent.ts` is the agent (`telegram-bot`). Each Telegram
  chat maps to one durable session through `telegram:{event.message.chat.id}`,
  and the conversation lives in the transcript storage: `storage` is set to
  `defaultStorage`, the platform's per-`chatId` snapshot, so memory survives run
  boundaries without a database and without history in the webhook payload.
- Replies are posted from the worker through the Bot API:
  `src/telegram/api.ts` and `src/telegram/reply.ts` (plain text, quoting the
  original message). `TELEGRAM_BOT_TOKEN`, `AI_GATEWAY_API_KEY` and
  `FIRECRAWL_API_KEY` therefore have to exist in the Trigger.dev environment —
  `npx trigger.dev@latest dev` reads `.env`, deployed environments need them on
  the Environment Variables page. The endpoint's signing secret lives under
  `TRIGGER_TELEGRAM_WEBHOOK_SECRET`. `src/config.ts` still loads `.env` (existing
  environment variables win) and validates each variable lazily.
- Live web lookups come from the Firecrawl SDK (`src/firecrawl/client.ts`, direct
  dependency `firecrawl`). `src/tools/firecrawl.ts` exposes `web_search`
  (Firecrawl search over `sources: ['web', 'alexandria']`, returning compact web
  results plus full structured-data tool contracts), `read_page` (scrape one
  URL) and `run_data_tool` (execute a discovered provider/capability via
  `scrape({ alexandria })`). The tools are registered in `telegram-agent.ts` on
  both `chat.agent({ tools })` and the managed `streamText`, with
  `stopWhen: stepCountIs(6)`. Tool calls have per-operation timeouts, clip
  oversized results, catch failures (logging them server-side and returning a
  safe recovery hint), and never surface Firecrawl/Alexandria names in
  customer-facing replies. `FIRECRAWL_API_KEY` is required for lookups.
  The agent's `TELEGRAM_AGENT_INSTRUCTIONS` tell the model to use the tools for
  live/local/structured questions without the customer naming a service; keep
  those instructions and the tool descriptions aligned when changing tools.

`AI_MODEL` selects the Gateway model slug (default
`google/gemini-2.5-flash-lite`); any `provider/model` from
https://ai-gateway.vercel.sh/v1/models works.

- `npm run telegram:webhook set <trigger-endpoint-url>` registers the endpoint's
  Webhook URL with `setWebhook` (passing `TRIGGER_TELEGRAM_WEBHOOK_SECRET` as
  `secret_token`); `info`, `delete` and `me` are also available.
- `npm run test:telegram` runs `test/telegram.test.ts`: message mapping, session
  keys/filters, reply planning and the channel egress, with a fake Bot API and no
  network, real token or Gateway credits.
- `pnpm test:firecrawl` runs `test/firecrawl.test.ts`: lookup-tool input/output
  shaping, truncation, error sanitization, and the agent instructions, with a
  fake Firecrawl client and no network, API key or credits.
- `npm run test:api` covers the Hono app, including that `/telegram/webhook` is
  no longer served.

## Railway deployment

Railway's service environment holds the production values; `.env` is a
development file. Its `TRIGGER_SECRET_KEY` is a dev key (`tr_dev_...`) and must
never reach Railway.

- Whenever environment variables are synced to Railway — the `use-railway`
  skill's env sync, `mcp__railway__set_variables`, or
  `railway variables --set` — exclude `TRIGGER_SECRET_KEY`. Read the keys from
  `.env`, drop that one, and push the rest.
- Never include it "to be safe", in a dumped `.env`, or in any bulk set: Railway
  already has the production key there, and setting variables triggers a
  redeploy, so an overwrite breaks production tasks. Changing it is a separate,
  explicit action a human asks for by name.
- After a sync, confirm `TRIGGER_SECRET_KEY` is still present and was not
  replaced (`list_variables` reports sealed variables by name only, so its value
  cannot be read back).

## Hono CLI

Run `npx hono --help` first, and use the CLI instead of a dev server.
The app is not at the default path, so pass `src/app.ts` to every command, and
mark `@trigger.dev/sdk` external (the temporary `/api/test` route triggers a
task): the CLI bundles the app for Node as ESM, and the Trigger.dev SDK's
CommonJS dependencies call `require` for Node built-ins, which fails inside that
bundle. `pnpm test:api` already passes the flag:

```
npx hono routes src/app.ts -e '@trigger.dev/sdk'
npx hono batch test/api-regression.jsonl src/app.ts -e '@trigger.dev/sdk'
```

## Docs

Fetch https://hono.dev/llms.txt to find the page, then fetch it with the `Accept: text/markdown` header, for example `curl -H "Accept: text/markdown" https://hono.dev/docs/guides/best-practices`.

<!-- TRIGGER.DEV SKILLS START -->
## Trigger.dev agent skills

This project has Trigger.dev agent skills installed in `.agents/skills/`. Before writing or changing Trigger.dev code (background tasks, scheduled tasks, realtime, or chat.agent AI agents), load the most relevant skill: `trigger-authoring-chat-agent`, `trigger-authoring-tasks`, `trigger-chat-agent-advanced`, `trigger-cost-savings`, `trigger-getting-started`, `trigger-realtime-and-frontend`.
<!-- TRIGGER.DEV SKILLS END -->
