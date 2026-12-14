import type { ClerkOAuthConfig } from '../config.js'

/**
 * Scopes the onboarding flow asks for. `openid` is what makes Clerk return an
 * ID token, but the linking task resolves the user from `/oauth/userinfo` with
 * the access token instead of trusting an unverified JWT payload.
 */
export const CLERK_DEVICE_SCOPES = 'openid profile email'

export type ClerkDeviceAuthorization = {
  deviceCode: string
  userCode: string
  verificationUri: string
  verificationUriComplete?: string
  expiresIn: number
  interval: number
}

export type ClerkDevicePollResult =
  | { status: 'approved'; accessToken: string }
  | { status: 'pending' }
  | { status: 'slow_down' }
  | { status: 'denied' }
  | { status: 'expired' }

export class ClerkDeviceAuthError extends Error {
  readonly code: string
  readonly status: number | undefined

  constructor(message: string, code: string, status?: number) {
    super(message)
    this.name = 'ClerkDeviceAuthError'
    this.code = code
    this.status = status
  }

  /** Invalid app configuration and denied grants will not fix themselves. */
  get retryable(): boolean {
    return ![
      'access_denied',
      'expired_token',
      'invalid_client',
      'invalid_grant',
      'invalid_request',
      'invalid_scope',
      'unauthorized_client',
    ].includes(this.code)
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

type OAuthMetadata = {
  issuer?: string
  device_authorization_endpoint: string
  token_endpoint: string
  userinfo_endpoint: string
}

export type ClerkDeviceAuthOptions = ClerkOAuthConfig & {
  scopes?: string
  fetchImpl?: FetchLike
  timeoutMs?: number
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const parseJson = async (response: Response): Promise<unknown> => {
  const text = await response.text()
  if (text.trim().length === 0) return undefined

  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

const oauthError = async (response: Response): Promise<ClerkDeviceAuthError> => {
  const body = await parseJson(response)
  const code =
    isRecord(body) && typeof body.error === 'string' ? body.error : `http_${response.status}`
  const description =
    isRecord(body) && typeof body.error_description === 'string'
      ? `: ${body.error_description.slice(0, 300)}`
      : ''

  return new ClerkDeviceAuthError(
    `Clerk OAuth request failed (${code}${description})`,
    code,
    response.status
  )
}

const readEndpoint = (value: unknown, name: string): string => {
  if (typeof value !== 'string' || value.length === 0) {
    throw new ClerkDeviceAuthError(
      `Clerk OAuth discovery did not advertise ${name}`,
      'invalid_metadata'
    )
  }
  return value
}

const requireString = (value: unknown, field: string): string => {
  if (typeof value !== 'string' || value.length === 0) {
    throw new ClerkDeviceAuthError(
      `Clerk OAuth response is missing ${field}`,
      'invalid_response'
    )
  }
  return value
}

const requirePositiveNumber = (value: unknown, field: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new ClerkDeviceAuthError(
      `Clerk OAuth response has an invalid ${field}`,
      'invalid_response'
    )
  }
  return value
}

/**
 * Minimal Clerk OAuth Device Authorization Grant client for the bot's public
 * OAuth application. No client secret is used or stored: public clients
 * identify themselves with their Client ID only.
 */
export class ClerkDeviceAuth {
  readonly #issuerUrl: string
  readonly #clientId: string
  readonly #scopes: string
  readonly #fetch: FetchLike
  readonly #timeoutMs: number
  #metadata: Promise<OAuthMetadata> | undefined

  constructor(options: ClerkDeviceAuthOptions) {
    this.#issuerUrl = options.issuerUrl.replace(/\/+$/, '')
    this.#clientId = options.clientId
    this.#scopes = options.scopes ?? CLERK_DEVICE_SCOPES
    this.#fetch = options.fetchImpl ?? ((input, init) => fetch(input, init))
    this.#timeoutMs = options.timeoutMs ?? 15_000
  }

  async #discover(): Promise<OAuthMetadata> {
    if (!this.#metadata) {
      this.#metadata = this.#loadMetadata().catch((error: unknown) => {
        this.#metadata = undefined
        throw error
      })
    }
    return this.#metadata
  }

  async #loadMetadata(): Promise<OAuthMetadata> {
    const response = await this.#fetch(
      `${this.#issuerUrl}/.well-known/openid-configuration`,
      {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(this.#timeoutMs),
      }
    )
    if (!response.ok) throw await oauthError(response)

    const body = await parseJson(response)
    if (!isRecord(body)) {
      throw new ClerkDeviceAuthError(
        'Clerk OAuth discovery returned an invalid response',
        'invalid_metadata'
      )
    }

    return {
      ...(typeof body.issuer === 'string' ? { issuer: body.issuer } : {}),
      device_authorization_endpoint: readEndpoint(
        body.device_authorization_endpoint,
        'device_authorization_endpoint'
      ),
      token_endpoint: readEndpoint(body.token_endpoint, 'token_endpoint'),
      userinfo_endpoint: readEndpoint(body.userinfo_endpoint, 'userinfo_endpoint'),
    }
  }

  /** Start a device authorization request and return the code to show the user. */
  async start(): Promise<ClerkDeviceAuthorization> {
    const metadata = await this.#discover()
    const response = await this.#fetch(metadata.device_authorization_endpoint, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: this.#clientId,
        scope: this.#scopes,
      }),
      signal: AbortSignal.timeout(this.#timeoutMs),
    })
    if (!response.ok) throw await oauthError(response)

    const body = await parseJson(response)
    if (!isRecord(body)) {
      throw new ClerkDeviceAuthError(
        'Clerk device authorization returned an invalid response',
        'invalid_response'
      )
    }

    const verificationUriComplete =
      typeof body.verification_uri_complete === 'string' &&
      body.verification_uri_complete.length > 0
        ? body.verification_uri_complete
        : undefined

    return {
      deviceCode: requireString(body.device_code, 'device_code'),
      userCode: requireString(body.user_code, 'user_code'),
      verificationUri: requireString(body.verification_uri, 'verification_uri'),
      ...(verificationUriComplete === undefined ? {} : { verificationUriComplete }),
      expiresIn: requirePositiveNumber(body.expires_in, 'expires_in'),
      interval: requirePositiveNumber(body.interval, 'interval'),
    }
  }

  /**
   * Poll the token endpoint once. Pending and terminal OAuth responses are
   * returned as values; malformed responses and configuration errors throw.
   */
  async poll(deviceCode: string): Promise<ClerkDevicePollResult> {
    const metadata = await this.#discover()
    const response = await this.#fetch(metadata.token_endpoint, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: this.#clientId,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: deviceCode,
      }),
      signal: AbortSignal.timeout(this.#timeoutMs),
    })
    const body = await parseJson(response)

    if (typeof body === 'object' && body !== null && 'error' in body) {
      const code = typeof body.error === 'string' ? body.error : 'unknown_error'
      if (code === 'authorization_pending') return { status: 'pending' }
      if (code === 'slow_down') return { status: 'slow_down' }
      if (code === 'access_denied') return { status: 'denied' }
      if (code === 'expired_token') return { status: 'expired' }

      const description =
        'error_description' in body && typeof body.error_description === 'string'
          ? `: ${body.error_description.slice(0, 300)}`
          : ''
      throw new ClerkDeviceAuthError(
        `Clerk OAuth token request failed (${code}${description})`,
        code,
        response.status
      )
    }

    if (!response.ok) throw await oauthError(response)
    if (!isRecord(body)) {
      throw new ClerkDeviceAuthError(
        'Clerk OAuth token endpoint returned an invalid response',
        'invalid_response'
      )
    }

    return {
      status: 'approved',
      accessToken: requireString(body.access_token, 'access_token'),
    }
  }

  /** Resolve the Clerk user ID that approved the device authorization. */
  async userInfo(accessToken: string): Promise<string> {
    const metadata = await this.#discover()
    const response = await this.#fetch(metadata.userinfo_endpoint, {
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${accessToken}`,
      },
      signal: AbortSignal.timeout(this.#timeoutMs),
    })
    if (!response.ok) throw await oauthError(response)

    const body = await parseJson(response)
    if (!isRecord(body)) {
      throw new ClerkDeviceAuthError(
        'Clerk userinfo endpoint returned an invalid response',
        'invalid_response'
      )
    }

    if (typeof body.sub === 'string' && body.sub.length > 0) return body.sub
    if (typeof body.user_id === 'string' && body.user_id.length > 0) return body.user_id
    throw new ClerkDeviceAuthError(
      'Clerk userinfo response is missing sub',
      'invalid_response'
    )
  }
}
