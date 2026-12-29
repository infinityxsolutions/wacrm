// ============================================================
// Knowledge-base changes from a spoken (or typed) instruction.
//
// The owner says "we now close at 8 on Sundays". The model PROPOSES a change as
// JSON: small find-and-replace edits and/or a paragraph to add, in one existing
// document or a new one. This module checks the proposal and applies it to a
// copy of the text. Nothing is saved here: the owner sees the result in the
// editor and presses Save. Pure functions, no I/O.
// ============================================================

import { extractJson } from '@/lib/agent/decision'

export interface KnowledgeDoc {
  id: string
  title: string
  content: string
}

export interface KnowledgeProposal {
  /** The document to change, or null for a new one. */
  id: string | null
  title: string
  content: string
  /** What changes, for the owner to check. `from` is empty for added text. */
  changes: { from: string; to: string }[]
}

export const MAX_INSTRUCTION = 2000
const MAX_EDITS = 20
/** Document text put in the prompt; a document past it is listed by title only. */
const MAX_DOC_CHARS = 60_000

export function buildKnowledgeEditPrompt(docs: readonly KnowledgeDoc[]): string {
  let used = 0
  const listed = docs.map((d, i) => {
    const fits = used + d.content.length <= MAX_DOC_CHARS
    if (fits) used += d.content.length
    return `### Document ${i + 1}: ${d.title}\n${fits ? d.content : '(text not shown: you may only add to this document, not edit it)'}`
  })
  return [
    "You maintain a business's knowledge base, which an assistant uses to answer its customers.",
    'The user message is what the business owner said, turned into text by speech recognition, so expect small mis-hearings and filler words.',
    'Work out the change they want and reply with ONLY one JSON object, no prose, no markdown:',
    '{"document": <document number, or null for a new document>, "title": "<title, only for a new document>", "edits": [{"find": "<text copied exactly from the document>", "replace": "<new text>"}], "add": "<text to add at the end, or empty>"}',
    'Rules:',
    '- If a document already covers the subject, change that one. Use null only when none does.',
    '- When the new information contradicts existing text, correct that text with an edit. Do not add a second, conflicting statement.',
    '- "find" must be copied character for character, appear only once in the document, and be as short as possible. To delete text, use an empty "replace".',
    '- Write clean, short, factual statements in the language the document uses, not a transcript.',
    '- Record only what the owner said. Never add facts, prices, times or promises of your own.',
    '- If you cannot tell what they want changed, reply {"document": null, "title": "", "edits": [], "add": ""}.',
    '',
    docs.length ? listed.join('\n\n') : '(The knowledge base is empty.)',
  ].join('\n')
}

const str = (v: unknown) => (typeof v === 'string' ? v : '')

/** Checks the model's proposal and applies it to a copy of the text. Null when it can't be used. */
export function parseKnowledgeEdit(raw: string, docs: readonly KnowledgeDoc[]): KnowledgeProposal | null {
  const json = extractJson(raw)
  if (typeof json !== 'object' || json === null) return null
  const o = json as Record<string, unknown>
  const add = str(o.add).trim()

  if (o.document === null || o.document === undefined) {
    const title = str(o.title).trim().slice(0, 200)
    return title && add ? { id: null, title, content: add, changes: [{ from: '', to: add }] } : null
  }

  const doc = docs[Number(o.document) - 1]
  if (!doc) return null
  const edits = Array.isArray(o.edits) ? o.edits : []
  if (edits.length > MAX_EDITS) return null
  let content = doc.content
  const changes: KnowledgeProposal['changes'] = []
  for (const e of edits as Record<string, unknown>[]) {
    const from = str(e?.find)
    if (!from || typeof e.replace !== 'string') return null
    const at = content.indexOf(from)
    // Missing or ambiguous: applying the rest would leave a half-made change.
    if (at === -1 || content.indexOf(from, at + 1) !== -1) return null
    if (from === e.replace) continue
    content = content.slice(0, at) + e.replace + content.slice(at + from.length)
    changes.push({ from, to: e.replace })
  }
  if (add) {
    content = `${content.trimEnd()}\n\n${add}`
    changes.push({ from: '', to: add })
  }
  if (changes.length === 0 || !content.trim()) return null
  return { id: doc.id, title: doc.title, content, changes }
}
