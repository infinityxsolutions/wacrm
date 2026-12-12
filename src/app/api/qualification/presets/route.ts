import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { assertWritable, getEntitlements } from '@/lib/billing/entitlements'
import { QualificationError, qualificationErrorResponse } from '@/lib/agent/qualification-errors'
import { isPresetName, QUALIFICATION_PRESETS } from '@/lib/agent/qualification-presets'

/**
 * POST /api/qualification/presets (admin) { preset } — add a starter set of questions.
 * Questions whose key already exists are left alone, so it is safe to click twice.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    assertWritable(await getEntitlements(supabase, accountId))
    const body = (await request.json().catch(() => null)) as { preset?: unknown } | null
    if (!isPresetName(body?.preset)) throw new QualificationError('unknown_preset')

    const { data: existing, error: listErr } = await supabase
      .from('qualification_fields')
      .select('key, sort_order')
      .eq('account_id', accountId)
      .limit(100)
    if (listErr) throw listErr
    const rows = (existing ?? []) as { key: string; sort_order: number }[]
    const have = new Set(rows.map((r) => r.key))
    const start = rows.reduce((m, r) => Math.max(m, r.sort_order), -1) + 1
    const fresh = QUALIFICATION_PRESETS[body.preset].filter((f) => !have.has(f.key))
    if (rows.length + fresh.length > 30) throw new QualificationError('too_many', 409)
    if (fresh.length > 0) {
      const { error } = await supabase.from('qualification_fields').insert(
        fresh.map((f, i) => ({
          account_id: accountId,
          key: f.key,
          label: f.label,
          question: f.question,
          kind: f.kind,
          choices: [],
          required: f.required,
          sort_order: Math.min(1000, start + i),
        })),
      )
      if (error) throw error
    }
    return NextResponse.json({ added: fresh.length })
  } catch (err) {
    return qualificationErrorResponse(err) ?? toErrorResponse(err)
  }
}
