import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ClerkAccountPortalError,
  resolveClerkBillingUrl,
} from '../src/clerk/account-portal.js'
import {
  ClerkBilling,
  ClerkBillingError,
  type ClerkBillingOptions,
} from '../src/clerk/billing.js'

const SECRET_KEY = 'sk_test_secret'
const API_BASE = 'https://api.clerk.test'
const USER_ID = 'user_abc'

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

const subscription = ({
  status = 'active',
  items = [{ status: 'active', planSlug: 'pro' }],
}: {
  status?: string
  items?: { status: string; planSlug: string | null }[]
} = {}) => ({
  object: 'commerce_subscription',
  id: 'csub_123',
  status,
  subscription_items: items.map((item, index) => ({
    object: 'commerce_subscription_item',
    id: `csub_item_${index}`,
    status: item.status,
    plan: item.planSlug === null ? null : { object: 'commerce_plan', slug: item.planSlug },
  })),
})

const billingWith = (
  response: Response | Error,
  options: Partial<ClerkBillingOptions> = {},
  requests: { url: string; init?: RequestInit }[] = []
): ClerkBilling =>
  new ClerkBilling({
    secretKey: SECRET_KEY,
    apiBaseUrl: API_BASE,
    fetchImpl: async (url, init) => {
      requests.push({ url, init })
      if (response instanceof Error) throw response
      return response
    },
    ...options,
  })

test('Clerk billing reads a user subscription with the instance secret key', async () => {
  const requests: { url: string; init?: RequestInit }[] = []
  const billing = billingWith(json(subscription()), {}, requests)

  assert.equal(await billing.hasActivePlan(USER_ID, 'pro'), true)
  assert.equal(requests.length, 1)
  assert.equal(
    requests[0]?.url,
    `${API_BASE}/v1/users/${USER_ID}/billing/subscription`
  )
  const headers = new Headers(requests[0]?.init?.headers)
  assert.equal(headers.get('authorization'), `Bearer ${SECRET_KEY}`)
  assert.equal(headers.get('accept'), 'application/json')
})

test('Clerk billing only grants the exact active plan slug', async () => {
  const cases: { body: unknown; expected: boolean }[] = [
    { body: subscription(), expected: true },
    {
      body: subscription({
        items: [
          { status: 'active', planSlug: 'free_user' },
          { status: 'active', planSlug: 'pro' },
        ],
      }),
      expected: true,
    },
    {
      body: subscription({ items: [{ status: 'active', planSlug: 'free_user' }] }),
      expected: false,
    },
    {
      body: subscription({ items: [{ status: 'active', planSlug: 'Pro' }] }),
      expected: false,
    },
    {
      body: subscription({
        items: [
          { status: 'past_due', planSlug: 'pro' },
          { status: 'canceled', planSlug: 'pro' },
        ],
      }),
      expected: false,
    },
    { body: subscription({ status: 'canceled' }), expected: false },
    { body: subscription({ status: 'past_due' }), expected: false },
    { body: subscription({ items: [] }), expected: false },
    {
      body: subscription({ items: [{ status: 'active', planSlug: null }] }),
      expected: false,
    },
  ]

  for (const { body, expected } of cases) {
    const billing = billingWith(json(body))
    assert.equal(await billing.hasActivePlan(USER_ID, 'pro'), expected)
  }
})

test('Clerk billing treats a missing subscription as not on the plan', async () => {
  const billing = billingWith(json({ error: 'not found' }, 404))

  assert.equal(await billing.getSubscription(USER_ID), null)
  assert.equal(await billing.hasActivePlan(USER_ID, 'pro'), false)
})

test('Clerk billing surfaces failed lookups without exposing the secret key', async () => {
  const billing = billingWith(json({ error: 'internal error' }, 500))

  await assert.rejects(
    () => billing.getSubscription(USER_ID),
    (error: unknown) => {
      assert.ok(error instanceof ClerkBillingError)
      assert.equal(error.status, 500)
      assert.match(error.message, /HTTP 500/)
      assert.doesNotMatch(error.message, new RegExp(SECRET_KEY))
      return true
    }
  )
})

test('Clerk billing rejects malformed responses and network failures', async () => {
  await assert.rejects(
    () => billingWith(json({ status: 'active' })).getSubscription(USER_ID),
    ClerkBillingError
  )
  await assert.rejects(
    () =>
      billingWith(
        json({ status: 'active', subscription_items: [{ plan: { slug: 'pro' } }] })
      ).getSubscription(USER_ID),
    ClerkBillingError
  )
  await assert.rejects(
    () => billingWith(new Error('network down')).getSubscription(USER_ID),
    ClerkBillingError
  )
})

test('Clerk account portal billing URL follows the hosted user profile URL', async () => {
  const previous = process.env.CLERK_ACCOUNT_PORTAL_URL
  delete process.env.CLERK_ACCOUNT_PORTAL_URL
  const requests: { url: string; init?: RequestInit }[] = []

  try {
    const url = await resolveClerkBillingUrl({
      frontendApiUrl: 'https://fapi.example.test',
      fetchImpl: async (requestUrl, init) => {
        requests.push({ url: requestUrl, init })
        return json({
          display_config: {
            user_profile_url: 'https://accounts.example.test/user',
          },
        })
      },
    })

    assert.equal(url, 'https://accounts.example.test/user/billing')
    assert.equal(requests.length, 1)
    assert.equal(requests[0]?.url, 'https://fapi.example.test/v1/environment')
  } finally {
    if (previous !== undefined) process.env.CLERK_ACCOUNT_PORTAL_URL = previous
  }
})

test('Clerk account portal billing URL prefers an explicit Account Portal base URL', async () => {
  let fetched = false
  const url = await resolveClerkBillingUrl({
    accountPortalUrl: 'https://accounts.example.test/',
    fetchImpl: async () => {
      fetched = true
      return json({})
    },
  })

  assert.equal(url, 'https://accounts.example.test/user/billing')
  assert.equal(fetched, false)
})

test('Clerk account portal billing URL fails closed when the environment is unusable', async () => {
  const previous = process.env.CLERK_ACCOUNT_PORTAL_URL
  delete process.env.CLERK_ACCOUNT_PORTAL_URL

  try {
    await assert.rejects(
      () =>
        resolveClerkBillingUrl({
          frontendApiUrl: 'https://fapi.example.test',
          fetchImpl: async () => json({ error: 'nope' }, 500),
        }),
      ClerkAccountPortalError
    )
    await assert.rejects(
      () =>
        resolveClerkBillingUrl({
          frontendApiUrl: 'https://fapi.example.test',
          fetchImpl: async () => json({ display_config: {} }),
        }),
      ClerkAccountPortalError
    )
  } finally {
    if (previous !== undefined) process.env.CLERK_ACCOUNT_PORTAL_URL = previous
  }
})
