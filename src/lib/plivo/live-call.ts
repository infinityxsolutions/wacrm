import { loadDecryptedPlivoConfig, supabaseAdmin, type DecryptedPlivoConfig } from '@/lib/plivo/config'

/**
 * Shared "is this call still live, and who can touch it" check for the
 * small REST actions a human agent takes mid-call (hangup, DTMF,
 * recording pause/resume) — every one of them needs the same three
 * things: the call belongs to this account, it's a Plivo call with a
 * live Plivo call UUID, and the account's Plivo credentials.
 */
export async function loadLiveCallLeg(
  accountId: string,
  callId: string,
): Promise<
  | { ok: true; plivoCallUuid: string; config: DecryptedPlivoConfig }
  | { ok: false; status: number; error: string }
> {
  const db = supabaseAdmin()
  const { data: call, error } = await db
    .from('calls')
    .select('id, account_id, provider, status, plivo_call_uuid')
    .eq('id', callId)
    .maybeSingle()
  if (error) throw error
  if (!call || call.account_id !== accountId) {
    return { ok: false, status: 404, error: 'Call not found' }
  }
  if (call.provider !== 'plivo' || !call.plivo_call_uuid) {
    return { ok: false, status: 400, error: 'This call has no live Plivo leg' }
  }
  if (call.status === 'completed' || call.status === 'missed' || call.status === 'failed') {
    return { ok: false, status: 409, error: 'This call has already ended' }
  }

  const config = await loadDecryptedPlivoConfig(accountId)
  if (!config) {
    return { ok: false, status: 400, error: 'Plivo is not configured for this account' }
  }

  return { ok: true, plivoCallUuid: call.plivo_call_uuid as string, config }
}
