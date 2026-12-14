/**
 * Manage the Telegram webhook for this bot.
 *
 *   pnpm telegram:webhook set <trigger.dev webhook url>
 *   pnpm telegram:webhook info
 *   pnpm telegram:webhook delete
 *   pnpm telegram:webhook me
 *
 * The URL to register is the `telegram` endpoint's Webhook URL on the Trigger.dev
 * Webhooks page (dashboard → Webhooks → telegram), not this app's own origin:
 * Trigger.dev verifies and stores every update before it reaches the agent.
 *
 * Reads TELEGRAM_BOT_TOKEN and, for `set`, TRIGGER_TELEGRAM_WEBHOOK_SECRET
 * (the Trigger.dev endpoint's signing secret) from the environment
 * (`.env` is loaded by src/config.ts).
 */
import { parseArgs } from 'node:util'
import {
  ConfigError,
  getTelegramApiBaseUrl,
  getTelegramBotToken,
  getTelegramWebhookSecret,
} from '../config.js'
import { TelegramApi } from '../telegram/api.js'
import type { WebhookInfo } from '../telegram/types.js'

const USAGE = `Usage: pnpm telegram:webhook <command> [options]

Commands:
  set <url>    Register the webhook URL, sending TRIGGER_TELEGRAM_WEBHOOK_SECRET
               as the X-Telegram-Bot-Api-Secret-Token header on every update.
               Use the Trigger.dev "telegram" endpoint's Webhook URL
  info         Show the current webhook configuration and last delivery error
  delete       Remove the webhook (the bot falls back to getUpdates)
  me           Show the bot identity for the configured token

Options:
  --drop-pending          Drop updates queued before/while the webhook changes
  --allowed-updates LIST  Comma-separated update types (default: message)
  --max-connections N     Concurrent webhook connections, 1-100 (default: 10)
  -h, --help              Show this help
`

/** Telegram only delivers webhooks to these ports (HTTPS also required). */
const ALLOWED_WEBHOOK_PORTS = new Set([443, 80, 88, 8443])

const validateWebhookUrl = (input: string): string => {
  let url: URL

  try {
    url = new URL(input)
  } catch {
    throw new Error(`Invalid webhook URL: ${input}`)
  }

  if (url.protocol !== 'https:') {
    throw new Error('Telegram only sends webhooks to HTTPS URLs')
  }

  const port = url.port === '' ? 443 : Number(url.port)
  if (!ALLOWED_WEBHOOK_PORTS.has(port)) {
    throw new Error(
      `Telegram only supports webhook ports 443, 80, 88 and 8443 (got ${port})`
    )
  }

  return url.toString()
}

const validateSecret = (secret: string): void => {
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(secret)) {
    throw new Error(
      'TRIGGER_TELEGRAM_WEBHOOK_SECRET must be 1-256 characters using only A-Z, a-z, 0-9, _ or -'
    )
  }
}

const printWebhookInfo = (info: WebhookInfo): void => {
  if (info.url === '') {
    console.log('No webhook configured — the bot is in long polling (getUpdates) mode.')
    return
  }

  console.log(`webhook url:            ${info.url}`)
  console.log(`pending updates:        ${info.pending_update_count}`)
  console.log(`max connections:        ${info.max_connections ?? 40}`)
  console.log(`allowed updates:        ${info.allowed_updates?.join(', ') ?? 'all (except a few)'}`)

  if (info.ip_address) console.log(`ip address:             ${info.ip_address}`)

  if (info.last_error_date !== undefined) {
    const at = new Date(info.last_error_date * 1000).toISOString()
    console.log(`last delivery error:    ${at} — ${info.last_error_message ?? 'unknown'}`)
  }
}

const main = async (): Promise<void> => {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      'drop-pending': { type: 'boolean', default: false },
      'allowed-updates': { type: 'string' },
      'max-connections': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })

  const [command, target] = positionals

  if (values.help || command === undefined) {
    console.log(USAGE)
    return
  }

  const api = new TelegramApi({
    token: getTelegramBotToken(),
    apiBaseUrl: getTelegramApiBaseUrl(),
  })

  switch (command) {
    case 'set': {
      if (target === undefined) {
        throw new Error('set requires a webhook URL')
      }

      const url = validateWebhookUrl(target)
      const secret = getTelegramWebhookSecret()
      validateSecret(secret)

      const allowedUpdates = values['allowed-updates']
        ? values['allowed-updates']
            .split(',')
            .map((type) => type.trim())
            .filter((type) => type.length > 0)
        : ['message']

      const maxConnections = values['max-connections']
        ? Number(values['max-connections'])
        : 10

      if (!Number.isInteger(maxConnections) || maxConnections < 1 || maxConnections > 100) {
        throw new Error('--max-connections must be an integer between 1 and 100')
      }

      await api.setWebhook({
        url,
        secret_token: secret,
        allowed_updates: allowedUpdates,
        max_connections: maxConnections,
        drop_pending_updates: values['drop-pending'],
      })

      console.log(`Webhook set to ${url}`)
      console.log(`  secret token:      configured (${secret.length} characters)`)
      console.log(`  allowed updates:   ${allowedUpdates.join(', ')}`)
      console.log(`  max connections:   ${maxConnections}`)
      console.log(`  drop pending:      ${values['drop-pending']}`)
      console.log(
        '\nMake sure the same value is stored as the signing secret of the Trigger.dev endpoint.'
      )
      console.log('\nSend the bot a message on Telegram to get an AI reply.')
      return
    }

    case 'info': {
      printWebhookInfo(await api.getWebhookInfo())
      return
    }

    case 'delete': {
      await api.deleteWebhook({ drop_pending_updates: values['drop-pending'] })
      console.log('Webhook removed. The bot will no longer receive updates until it is set again.')
      return
    }

    case 'me': {
      const me = await api.getMe()
      console.log(`id:       ${me.id}`)
      console.log(`username: @${me.username ?? 'unknown'}`)
      console.log(`name:     ${me.first_name}`)
      return
    }

    default:
      throw new Error(`Unknown command: ${command}\n\n${USAGE}`)
  }
}

main().catch((error: unknown) => {
  if (error instanceof ConfigError) {
    console.error(`error: ${error.message}`)
    console.error('Add it to .env or the process environment, then try again.')
  } else {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`)
  }

  process.exitCode = 1
})
