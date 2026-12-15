type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

const DEFAULT_CLERK_API_BASE_URL = 'https://api.clerk.com'
const DEFAULT_TIMEOUT_MS = 10_000

export class ClerkBillingError extends Error {
  readonly status: number | undefined

  constructor(message: string, status?: number) {
    super(message)
    this.name = 'ClerkBillingError'
    this.status = status
  }
}

export type ClerkBillingSubscription = {
  status: string
  items: {
    status: string
    planSlug: string | null
  }[]
}

export type ClerkBillingOptions = {
  secretKey: string
  apiBaseUrl?: string
  fetchImpl?: FetchLike
  timeoutMs?: number
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const parseSubscription = (body: unknown): ClerkBillingSubscription => {
  if (
    !isRecord(body) ||
    typeof body.status !== 'string' ||
    !Array.isArray(body.subscription_items)
  ) {
    throw new ClerkBillingError('Clerk billing returned an invalid subscription', 200)
  }

  const items = body.subscription_items.map((item) => {
    if (!isRecord(item) || typeof item.status !== 'string') {
      throw new ClerkBillingError('Clerk billing returned an invalid subscription item', 200)
    }

    const plan = isRecord(item.plan) ? item.plan : null
    return {
      status: item.status,
      planSlug: plan !== null && typeof plan.slug === 'string' ? plan.slug : null,
    }
  })

  return { status: body.status, items }
}

/**
 * Read a user's Clerk Billing subscription. Clerk's Backend API needs the
 * instance secret key because Telegram does not carry a browser session.
 */
export class ClerkBilling {
  readonly #secretKey: string
  readonly #apiBaseUrl: string
  readonly #fetch: FetchLike
  readonly #timeoutMs: number

  constructor(options: ClerkBillingOptions) {
    this.#secretKey = options.secretKey
    this.#apiBaseUrl = (options.apiBaseUrl ?? DEFAULT_CLERK_API_BASE_URL).replace(/\/+$/, '')
    this.#fetch = options.fetchImpl ?? ((input, init) => fetch(input, init))
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  async getSubscription(userId: string): Promise<ClerkBillingSubscription | null> {
    let response: Response
    try {
      response = await this.#fetch(
        `${this.#apiBaseUrl}/v1/users/${encodeURIComponent(userId)}/billing/subscription`,
        {
          headers: {
            accept: 'application/json',
            authorization: `Bearer ${this.#secretKey}`,
          },
          signal: AbortSignal.timeout(this.#timeoutMs),
        }
      )
    } catch (error) {
      throw new ClerkBillingError(
        `Clerk billing request failed: ${(error as Error).message}`
      )
    }

    // A user who has never had a billing subscription can come back as 404;
    // that is a valid "no plan" answer rather than a lookup failure.
    if (response.status === 404) return null
    if (!response.ok) {
      throw new ClerkBillingError(
        `Clerk billing request failed (HTTP ${response.status})`,
        response.status
      )
    }

    let body: unknown
    try {
      body = await response.json()
    } catch {
      throw new ClerkBillingError('Clerk billing returned invalid JSON', response.status)
    }

    return parseSubscription(body)
  }

  async hasActivePlan(userId: string, planSlug: string): Promise<boolean> {
    const subscription = await this.getSubscription(userId)
    if (subscription === null || subscription.status !== 'active') return false

    return subscription.items.some(
      (item) => item.status === 'active' && item.planSlug === planSlug
    )
  }
}
