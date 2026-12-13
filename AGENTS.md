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

`POST /telegram/webhook` is implemented in `src/routes/telegram.ts` and mounted in
`src/app.ts`. It verifies the `X-Telegram-Bot-Api-Secret-Token` header against
`TELEGRAM_WEBHOOK_SECRET` in constant time, then answers the incoming message
with a model reply: `src/ai/reply.ts` calls the AI SDK (`generateText`) with a
cheap AI Gateway model and `src/telegram/reply.ts` turns the text into a
`sendMessage` call that quotes the original message. Messages without text or a
caption get a short notice instead of a model call. `src/config.ts` loads `.env`
(existing environment variables win) and validates `TELEGRAM_BOT_TOKEN`,
`TELEGRAM_WEBHOOK_SECRET` and `AI_GATEWAY_API_KEY` lazily, so routes that do not
need them keep working without configuration.

`AI_MODEL` selects the Gateway model slug (default
`google/gemini-2.5-flash-lite`); any `provider/model` from
https://ai-gateway.vercel.sh/v1/models works.

- `npm run telegram:webhook set <https-url>` registers the webhook (passes the
  secret as `secret_token`); `info`, `delete` and `me` are also available.
- `npm run test:telegram` runs the webhook unit tests in `test/telegram.test.ts`
  with a fake Bot API and a fake reply generator, so no network, real token or
  Gateway credits are needed.
- `npm run test:api` covers the unauthenticated webhook responses (401/405).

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
mark the AI SDK packages and the Trigger.dev SDK external: the CLI bundles the
app for Node as ESM, and `@vercel/oidc` (a CommonJS dependency of
`@ai-sdk/gateway`) plus the Trigger.dev SDK's CommonJS dependencies call
`require` for Node built-ins, which fails inside that bundle. `pnpm test:api`
already passes the flags:

```
npx hono routes src/app.ts -e ai -e @ai-sdk/gateway -e @trigger.dev/sdk
npx hono batch test/api-regression.jsonl src/app.ts -e ai -e @ai-sdk/gateway -e @trigger.dev/sdk
```

## Docs

Fetch https://hono.dev/llms.txt to find the page, then fetch it with the `Accept: text/markdown` header, for example `curl -H "Accept: text/markdown" https://hono.dev/docs/guides/best-practices`.

<!-- TRIGGER.DEV SKILLS START -->
## Trigger.dev agent skills

This project has Trigger.dev agent skills installed in `.agents/skills/`. Before writing or changing Trigger.dev code (background tasks, scheduled tasks, realtime, or chat.agent AI agents), load the most relevant skill: `trigger-authoring-chat-agent`, `trigger-authoring-tasks`, `trigger-chat-agent-advanced`, `trigger-cost-savings`, `trigger-getting-started`, `trigger-realtime-and-frontend`.
<!-- TRIGGER.DEV SKILLS END -->
