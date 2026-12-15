import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

if (typeof process.loadEnvFile === 'function') {
  try {
    process.loadEnvFile()
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
}

if (!process.env.SENTRY_AUTH_TOKEN) {
  console.log('Sentry source map upload skipped: SENTRY_AUTH_TOKEN is not set.')
  process.exit(0)
}

const sentryBin = join(
  dirname(fileURLToPath(import.meta.resolve('sentry'))),
  'bin.cjs'
)

for (const command of ['inject', 'upload']) {
  const result = spawnSync(process.execPath, [sentryBin, 'sourcemap', command, 'dist'], {
    stdio: 'inherit',
  })

  if (result.error) {
    console.error(`Could not run the Sentry CLI: ${result.error.message}`)
    process.exit(1)
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}
