import { getClerkAccountPortalUrl, getClerkFrontendApiUrl } from '../config.js'

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

const DEFAULT_TIMEOUT_MS = 10_000
const BILLING_TAB_PATH = '/billing'

export class ClerkAccountPortalError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ClerkAccountPortalError'
  }
}

export type ClerkAccountPortalOptions = {
  accountPortalUrl?: string
  frontendApiUrl?: string
  fetchImpl?: FetchLike
  timeoutMs?: number
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const webUrl = (value: unknown, field: string): string => {
  if (typeof value !== 'string' || value.length === 0) {
    throw new ClerkAccountPortalError(`Clerk environment is missing ${field}`)
  }

  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new ClerkAccountPortalError(`Clerk environment returned an invalid ${field}`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new ClerkAccountPortalError(`Clerk environment returned an invalid ${field}`)
  }

  return url.toString().replace(/\/+$/, '')
}

const readUserProfileUrl = async (options: ClerkAccountPortalOptions): Promise<string> => {
  const frontendApiUrl = (
    options.frontendApiUrl ?? getClerkFrontendApiUrl()
  ).replace(/\/+$/, '')
  const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init))

  let response: Response
  try {
    response = await fetchImpl(`${frontendApiUrl}/v1/environment`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    })
  } catch (error) {
    throw new ClerkAccountPortalError(
      `Clerk environment request failed: ${(error as Error).message}`
    )
  }

  if (!response.ok) {
    throw new ClerkAccountPortalError(
      `Clerk environment request failed (HTTP ${response.status})`
    )
  }

  let body: unknown
  try {
    body = await response.json()
  } catch {
    throw new ClerkAccountPortalError('Clerk environment returned invalid JSON')
  }

  const displayConfig = isRecord(body) ? body.display_config : undefined
  const userProfileUrl = isRecord(displayConfig)
    ? displayConfig.user_profile_url
    : undefined

  return webUrl(userProfileUrl, 'display_config.user_profile_url')
}

/**
 * Resolve the hosted Account Portal page where a user upgrades their plan.
 * The Account Portal can live on a different host than the Frontend API, so
 * use an explicit override when present and otherwise read the portal's own
 * profile URL from the instance environment.
 */
export const resolveClerkBillingUrl = async (
  options: ClerkAccountPortalOptions = {}
): Promise<string> => {
  const configured = options.accountPortalUrl ?? getClerkAccountPortalUrl()
  if (configured !== undefined) {
    return `${configured.replace(/\/+$/, '')}/user${BILLING_TAB_PATH}`
  }

  const userProfileUrl = await readUserProfileUrl(options)
  return `${userProfileUrl}${BILLING_TAB_PATH}`
}

let cachedBillingUrl: Promise<string> | undefined

/** Cached billing-tab URL for the lifetime of the process. */
export const getClerkBillingUrl = (): Promise<string> => {
  if (cachedBillingUrl === undefined) {
    cachedBillingUrl = resolveClerkBillingUrl().catch((error: unknown) => {
      cachedBillingUrl = undefined
      throw error
    })
  }
  return cachedBillingUrl
}
