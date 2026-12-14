import { Firecrawl } from 'firecrawl'
import { getFirecrawlApiKey } from '../config.js'

/**
 * The SDK retries some transient failures itself. Keep its own timeout short:
 * every tool call also passes a tighter per-operation timeout, and the agent
 * turn has an overall deadline.
 */
const CLIENT_TIMEOUT_MS = 30_000

/**
 * Build a Firecrawl client from the validated project configuration.
 *
 * Constructed per call so a missing key fails the lookup with a clear config
 * error instead of being picked up implicitly from the worker environment.
 */
export const createFirecrawlClient = (): Firecrawl =>
  new Firecrawl({
    apiKey: getFirecrawlApiKey(),
    timeoutMs: CLIENT_TIMEOUT_MS,
    maxRetries: 2,
  })
