# AGENTS.md

A [Hono](https://hono.dev) app running on Node.js. The Hono app is `src/app.ts` (default export); `src/index.ts` serves it with `@hono/node-server` on port 3000.

## Run

The commands below are written for npm. If the project has a `pnpm-lock.yaml`, `yarn.lock`, or `bun.lock`, use that package manager instead.

- `npm install`
- `npm run dev` starts the server with tsx in watch mode. It is for humans; do not start it to check your work.
- `npm run build` compiles with tsc to `dist/`; `npm start` runs it.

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

## Hono CLI

Run `npx hono --help` first, and use the CLI instead of a dev server.
The app is not at the default path, so pass `src/app.ts` to every command, and
mark the AI SDK packages external: the CLI bundles the app for Node as ESM, and
`@vercel/oidc` (a CommonJS dependency of `@ai-sdk/gateway`) calls `require` for
Node built-ins, which fails inside that bundle. `pnpm test:api` already passes
the flags:

```
npx hono routes src/app.ts -e ai -e @ai-sdk/gateway
npx hono batch test/api-regression.jsonl src/app.ts -e ai -e @ai-sdk/gateway
```

## Docs

Fetch https://hono.dev/llms.txt to find the page, then fetch it with the `Accept: text/markdown` header, for example `curl -H "Accept: text/markdown" https://hono.dev/docs/guides/best-practices`.
