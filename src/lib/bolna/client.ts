/**
 * Thin Bolna Voice AI REST API client.
 *
 * Bolna's calling API is plain HTTPS + Bearer token (no SDK dependency
 * needed for the handful of calls this app makes: verify the key,
 * place an outbound call). Mirrors the hand-rolled-fetch style of
 * src/lib/plivo/client.ts rather than pulling in a Bolna SDK.
 */

const BOLNA_API_BASE = 'https://api.bolna.ai'

export class BolnaApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public body: unknown,
  ) {
    super(message)
    this.name = 'BolnaApiError'
  }
}

async function bolnaFetch(apiKey: string, path: string, init: RequestInit = {}): Promise<unknown> {
  const res = await fetch(`${BOLNA_API_BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(init.headers ?? {}),
    },
  })
  const text = await res.text()
  const body = text ? JSON.parse(text) : null
  if (!res.ok) {
    throw new BolnaApiError(
      (body as { message?: string; error?: string } | null)?.message ??
        (body as { error?: string } | null)?.error ??
        `Bolna API error (${res.status})`,
      res.status,
      body,
    )
  }
  return body
}

/** Used by the Settings "Test connection" check — fails fast on a bad API key. */
export async function verifyBolnaApiKey(apiKey: string): Promise<void> {
  await bolnaFetch(apiKey, '/user/me')
}

export interface PlaceBolnaCallArgs {
  apiKey: string
  agentId: string
  recipientPhoneNumber: string
  /** Omit to use the agent's own configured number / Bolna's default. */
  fromPhoneNumber?: string
}

/** Places an outbound voice-AI call. Returns Bolna's own execution id. */
export async function placeBolnaCall(args: PlaceBolnaCallArgs): Promise<{ executionId: string }> {
  const data = (await bolnaFetch(args.apiKey, '/call', {
    method: 'POST',
    body: JSON.stringify({
      agent_id: args.agentId,
      recipient_phone_number: args.recipientPhoneNumber,
      ...(args.fromPhoneNumber ? { from_phone_number: args.fromPhoneNumber } : {}),
    }),
  })) as { execution_id?: string; id?: string }
  const executionId = data.execution_id ?? data.id
  if (!executionId) {
    throw new BolnaApiError('Bolna did not return an execution id', 502, data)
  }
  return { executionId }
}
