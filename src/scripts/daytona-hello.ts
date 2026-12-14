/**
 * Verify Daytona end to end.
 *
 *   pnpm daytona:hello
 *
 * Creates a Python sandbox through the Daytona v0 namespace, runs a
 * "Hello World" program inside it, prints the captured output, and deletes the
 * sandbox. Reads DAYTONA_API_KEY from the environment or `.env`; create one at
 * https://app.daytona.io/dashboard/keys.
 */
import { Daytona } from '@daytona/sdk'
import type { Sandbox } from '@daytona/sdk/v0'

const daytona = new Daytona()
let sandbox: Sandbox | undefined

try {
  console.log('Creating sandbox...')
  sandbox = await daytona.v0.create({ language: 'python' })
  console.log(`Sandbox created: ${sandbox.id}`)

  const response = await sandbox.process.codeRun('print("Hello World")')
  console.log(`Exit code: ${response.exitCode}`)
  console.log(`Output: ${response.result.trim()}`)

  if (response.exitCode !== 0 || response.result.trim() !== 'Hello World') {
    throw new Error(
      `Hello World program failed: exit code ${response.exitCode}, output ${JSON.stringify(response.result)}`,
    )
  }
} finally {
  if (sandbox) {
    await daytona.v0.delete(sandbox, 60, true)
    console.log(`Sandbox deleted: ${sandbox.id}`)
  }
}
