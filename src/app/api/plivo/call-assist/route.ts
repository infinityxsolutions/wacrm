import { NextResponse } from 'next/server'
import { ForbiddenError, UnauthorizedError, requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/plivo/config'
import { loadAiConfig } from '@/lib/ai/config'
import { retrieveKnowledge } from '@/lib/ai/knowledge'
import { buildConversationContext } from '@/lib/ai/context'
import { buildSystemPrompt } from '@/lib/ai/defaults'
import { generateReply } from '@/lib/ai/generate'
import { AiError } from '@/lib/ai/types'
import type { ChatMessage } from '@/lib/ai/types'
import { logAiUsage } from '@/lib/ai/usage'
import { checkRateLimit, RATE_LIMITS } from '@/lib/rate-limit'

/**
 * Live in-call copilot for an agent taking a WhatsApp voice call through
 * the browser softphone (src/components/calls/softphone.tsx). There's no
 * speech-to-text feed wired up yet, so the agent types a quick note of
 * what the caller just said and gets back a suggested line to say next
 * (and, for a real objection, which one it is) — grounded in the
 * account's AI business-context + knowledge base, same source of truth
 * as WhatsApp auto-reply/draft, so the coach never contradicts them.
 *
 * Stateless on the server: the client keeps the running list of notes
 * for the call (`turns`) and resends it each time, same shape the
 * softphone already renders. `fromNumber`, when the caller's WhatsApp
 * number is known, pulls in the contact's own prior WhatsApp history
 * for extra grounding — nice-to-have, never required.
 */
export async function POST(req: Request) {
  try {
    const { accountId } = await requireRole('agent')

    const body = (await req.json().catch(() => null)) as {
      turns?: unknown
      fromNumber?: unknown
    } | null
    if (!body) {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
    }

    const turns = Array.isArray(body.turns) ? body.turns : []
    const notes: ChatMessage[] = turns
      .filter(
        (t): t is { role: string; text: string } =>
          !!t && typeof t === 'object' && typeof (t as { text?: unknown }).text === 'string',
      )
      .map((t): ChatMessage => ({
        role: t.role === 'coach' ? 'assistant' : 'user',
        content: t.text.trim(),
      }))
      .filter((m) => m.content.length > 0)
      .slice(-20)

    if (notes.length === 0) {
      return NextResponse.json({ error: 'Nothing to react to yet' }, { status: 400 })
    }

    const rateLimit = checkRateLimit(`call-assist:${accountId}`, RATE_LIMITS.aiAutoReplyAccount)
    if (!rateLimit.success) {
      return NextResponse.json(
        { error: 'Too many coaching requests right now — try again in a moment.' },
        { status: 429 },
      )
    }

    const db = supabaseAdmin()
    const config = await loadAiConfig(db, accountId)
    if (!config) {
      return NextResponse.json(
        { error: 'Set up the AI assistant for this account first in Settings → AI Agent.' },
        { status: 400 },
      )
    }

    // Best-effort: fold in the caller's own prior WhatsApp history, if
    // we can match their number to a known contact + conversation. Never
    // worth failing the whole request over.
    let priorHistory: ChatMessage[] = []
    const fromNumber = typeof body.fromNumber === 'string' ? body.fromNumber.trim() : ''
    if (fromNumber) {
      try {
        const digits = fromNumber.replace(/[^\d]/g, '').slice(-10)
        if (digits) {
          const { data: contact } = await db
            .from('contacts')
            .select('id')
            .eq('account_id', accountId)
            .ilike('phone', `%${digits}`)
            .limit(1)
            .maybeSingle()
          if (contact) {
            const { data: conv } = await db
              .from('conversations')
              .select('id')
              .eq('account_id', accountId)
              .eq('contact_id', contact.id)
              .order('updated_at', { ascending: false })
              .limit(1)
              .maybeSingle()
            if (conv) {
              priorHistory = await buildConversationContext(db, conv.id, 12)
            }
          }
        }
      } catch {
        // no contact match / lookup hiccup — the coach still works, just
        // without this extra grounding
      }
    }

    const latestNote = notes[notes.length - 1].content
    const knowledge = await retrieveKnowledge(db, accountId, config, latestNote)

    const systemPrompt = buildSystemPrompt({
      userPrompt: config.systemPrompt,
      mode: 'call_coach',
      knowledge,
    })

    const messages: ChatMessage[] = [
      ...priorHistory,
      ...(priorHistory.length > 0
        ? [
            {
              role: 'assistant' as const,
              content:
                '(That was their prior WhatsApp history with us, for context. The live call starts now.)',
            },
          ]
        : []),
      ...notes,
    ]

    const { text, usage } = await generateReply({ config, systemPrompt, messages })

    void logAiUsage(db, {
      accountId,
      conversationId: null,
      mode: 'draft',
      usage,
      provider: config.provider,
      model: config.model,
      keySource: config.keySource ?? 'own',
    }).catch(() => {})

    return NextResponse.json({ suggestion: text })
  } catch (err) {
    if (err instanceof UnauthorizedError || err instanceof ForbiddenError) {
      return toErrorResponse(err)
    }
    if (err instanceof AiError) {
      return NextResponse.json({ error: err.message }, { status: err.status ?? 502 })
    }
    console.error('[call-assist]', err)
    return NextResponse.json({ error: 'Could not get a suggestion right now' }, { status: 500 })
  }
}
