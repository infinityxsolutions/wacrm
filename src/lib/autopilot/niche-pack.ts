import type { TemplatePayload } from '@/lib/whatsapp/template-validators'
import type { AutopilotSetup, GeneratedDoc, ValidationResult } from './types'

// ============================================================
// Shared engine for the niche Autopilot packs (retail, real estate and others).
//
// A pack is plain data plus a few small functions: its questionnaire fields,
// pipeline, rules, hand-over triggers and WhatsApp templates. This module turns
// a pack and the owner's answers into a complete setup, so every niche gets the
// same grounding rule as car detailing: business facts come ONLY from the
// answers, anything left blank is left out, and the agent hands over instead of
// guessing. Pure functions: no I/O.
// ============================================================

export interface NicheExtraField {
  key: string
  label: string
  placeholder?: string
  required?: boolean
  /** Show as a multi-line box. */
  long?: boolean
  /** Which knowledge document the answer is written into. */
  doc: 'policies' | 'location'
}

export interface NicheOffering {
  name: string
  /** Free text so owners can write "from ₹499", "₹45 lakh onwards", "₹500 consultation". */
  price?: string
  note?: string
}

export interface NicheAnswers {
  businessName: string
  city: string
  address: string
  openingHours: string
  mapsLink?: string
  contactPhone?: string
  instagram?: string
  languages: string[]
  offerings: NicheOffering[]
  extras: Record<string, string>
  paymentMethods: string[]
  currentOffer?: string
  highlights?: string
  googleReviewLink?: string
  tone: 'friendly' | 'premium'
}

export interface NichePack {
  id: string
  /** Shown in the picker, e.g. "Retail store". */
  label: string
  /** Heading above the list of products / treatments / properties. */
  offeringsLabel: string
  offeringNameHint: string
  offeringPriceHint: string
  offeringNoteHint: string
  extraFields: NicheExtraField[]
  /** "a fashion boutique", used in the agent's introduction. */
  noun: (a: NicheAnswers) => string
  /** The one-line goal the agent works toward. */
  goal: string
  /** Numbered conversation steps for the agent. */
  steps: string[]
  /** Niche-specific rules, added to the common ones. */
  rules: string[]
  /** Situations where the agent must hand over to a person. */
  handover: string[]
  offeringsDocTitle: string
  policiesDocTitle: string
  pipeline: { name: string; stages: { name: string; color: string }[] }
  baseTags: { name: string; color: string }[]
  faq: (a: NicheAnswers) => string[]
  welcome: (a: NicheAnswers) => string
  /** Quick reply that moves the customer to the next step (order, book, visit). */
  cta: { title: string; text: (a: NicheAnswers) => string }
  templates: (a: NicheAnswers) => TemplatePayload[]
}

// ------------------------------------------------------------
// Validation
// ------------------------------------------------------------

const MAX_TEXT = 500
const MAX_OFFERINGS = 20

function text(v: unknown, max = MAX_TEXT): string | undefined {
  if (typeof v !== 'string') return undefined
  const s = v.trim().replace(/\s+/g, ' ')
  return s ? s.slice(0, max) : undefined
}

function url(v: unknown): string | undefined {
  const s = text(v, 300)
  if (!s) return undefined
  try {
    const u = new URL(s)
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : undefined
  } catch {
    return undefined
  }
}

function list(v: unknown, max = 8): string[] {
  if (!Array.isArray(v)) return []
  return [...new Set(v.map((x) => text(x, 40)).filter((x): x is string => !!x))].slice(0, max)
}

/** Validate and normalise raw questionnaire input for a pack. */
export function parseNicheAnswers(pack: NichePack, raw: unknown): ValidationResult<NicheAnswers> {
  const errors: string[] = []
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>

  const businessName = text(b.businessName, 80)
  const city = text(b.city, 60)
  const address = text(b.address, 300)
  const openingHours = text(b.openingHours, 200)
  if (!businessName) errors.push('Business name is required')
  if (!city) errors.push('City is required')
  if (!address) errors.push('Address or area is required')
  if (!openingHours) errors.push('Opening hours are required')

  const offerings: NicheOffering[] = []
  for (const item of Array.isArray(b.offerings) ? b.offerings : []) {
    if (!item || typeof item !== 'object') continue
    const o = item as Record<string, unknown>
    const name = text(o.name, 80)
    if (!name || offerings.some((x) => x.name.toLowerCase() === name.toLowerCase())) continue
    if (offerings.length >= MAX_OFFERINGS) break
    const price = text(o.price, 60)
    const note = text(o.note, 200)
    offerings.push({ name, ...(price ? { price } : {}), ...(note ? { note } : {}) })
  }
  if (offerings.length === 0) errors.push(`Add at least one entry under "${pack.offeringsLabel}"`)

  const rawExtras = (b.extras && typeof b.extras === 'object' ? b.extras : {}) as Record<string, unknown>
  const extras: Record<string, string> = {}
  for (const f of pack.extraFields) {
    const v = text(rawExtras[f.key], 400)
    if (v) extras[f.key] = v
    else if (f.required) errors.push(`${f.label} is required`)
  }

  if (errors.length > 0) return { ok: false, errors }
  const languages = list(b.languages)
  return {
    ok: true,
    value: {
      businessName: businessName!,
      city: city!,
      address: address!,
      openingHours: openingHours!,
      ...(url(b.mapsLink) ? { mapsLink: url(b.mapsLink) } : {}),
      ...(text(b.contactPhone, 20) ? { contactPhone: text(b.contactPhone, 20) } : {}),
      ...(text(b.instagram, 80) ? { instagram: text(b.instagram, 80) } : {}),
      languages: languages.length ? languages : ['English'],
      offerings,
      extras,
      paymentMethods: list(b.paymentMethods),
      ...(text(b.currentOffer, 200) ? { currentOffer: text(b.currentOffer, 200) } : {}),
      ...(text(b.highlights, 400) ? { highlights: text(b.highlights, 400) } : {}),
      ...(url(b.googleReviewLink) ? { googleReviewLink: url(b.googleReviewLink) } : {}),
      tone: b.tone === 'premium' ? 'premium' : 'friendly',
    },
  }
}

// ------------------------------------------------------------
// Generation
// ------------------------------------------------------------

/** Template names must be unique per account and match Meta's rules. */
export function templateName(base: string): string {
  return base.toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 60)
}

function sentence(parts: (string | undefined | false)[]): string {
  return parts.filter(Boolean).join(' ')
}

function offeringLine(o: NicheOffering): string {
  return sentence([`${o.name}:`, o.price ? `${o.price}.` : 'Price confirmed by the team.', o.note ? `${o.note}.` : ''])
}

function buildSystemPrompt(pack: NichePack, a: NicheAnswers): string {
  const tone =
    a.tone === 'premium'
      ? 'polished, calm and premium, like a high-end concierge'
      : 'warm, friendly and helpful, like a trusted local expert'
  return [
    `You are the WhatsApp assistant for ${a.businessName}, ${pack.noun(a)} in ${a.city}.`,
    `Your tone is ${tone}. Keep replies short (2–4 lines), use simple words and at most one emoji.`,
    `Reply in the customer's language when it is one of: ${a.languages.join(', ')}. Otherwise reply in English.`,
    '',
    `Your goal: ${pack.goal}`,
    ...pack.steps.map((s, i) => `${i + 1}. ${s}`),
    '',
    `${pack.offeringsLabel}: ${a.offerings.map((o) => o.name).join(', ')}.`,
    a.highlights ? `What makes us different: ${a.highlights}` : '',
    a.currentOffer ? `Current offer (mention it when relevant): ${a.currentOffer}` : '',
    '',
    'Rules:',
    '- Never invent prices, discounts, availability, timelines or policies. If something is not in the knowledge base, say the team will confirm and hand over.',
    ...pack.rules.map((r) => `- ${r}`),
    `- Hand over to a human when: ${pack.handover.join('; ')}.`,
    '- Never ask for card numbers, OTPs or passwords.',
    '- Do not discuss competitors. Do not make promises on behalf of the team.',
  ]
    .filter((line, i, arr) => !(line === '' && arr[i - 1] === ''))
    .join('\n')
    .trim()
}

function buildKnowledge(pack: NichePack, a: NicheAnswers): GeneratedDoc[] {
  const docs: GeneratedDoc[] = []
  const extra = (doc: NicheExtraField['doc']) =>
    pack.extraFields.filter((f) => f.doc === doc && a.extras[f.key]).map((f) => `${f.label}: ${a.extras[f.key]}.`)

  docs.push({
    title: pack.offeringsDocTitle,
    content: [
      `${a.businessName} in ${a.city} offers the following. Prices are in Indian rupees as written.`,
      ...a.offerings.map(offeringLine),
      'If a price is not listed, the team confirms it.',
    ].join('\n'),
  })

  docs.push({
    title: 'Location, timings and contact',
    content: [
      `${a.businessName} is at ${a.address}, ${a.city}.`,
      a.mapsLink ? `Google Maps: ${a.mapsLink}` : '',
      `Opening hours: ${a.openingHours}.`,
      a.contactPhone ? `Phone: ${a.contactPhone}.` : '',
      a.instagram ? `Instagram: ${a.instagram}.` : '',
      ...extra('location'),
    ]
      .filter(Boolean)
      .join('\n'),
  })

  const policies = [
    ...extra('policies'),
    a.paymentMethods.length ? `Payment methods accepted: ${a.paymentMethods.join(', ')}.` : '',
  ].filter(Boolean)
  if (policies.length) docs.push({ title: pack.policiesDocTitle, content: policies.join('\n') })

  if (a.currentOffer) {
    docs.push({ title: 'Current offer', content: `Current offer at ${a.businessName}: ${a.currentOffer}.` })
  }

  docs.push({ title: 'Frequently asked questions', content: pack.faq(a).join('\n') })
  return docs
}

function buildQuickReplies(pack: NichePack, a: NicheAnswers) {
  const menu = a.offerings.map((o) => `• ${o.name}${o.price ? ` — ${o.price}` : ''}`).join('\n')
  const replies = [
    { title: 'Welcome', content_text: pack.welcome(a) },
    {
      title: pack.offeringsLabel,
      content_text: `Here's what we have at ${a.businessName}:\n${menu}\n\nTell me what you are looking for and I'll help.`,
    },
    {
      title: 'Location & timings',
      content_text: sentence([
        `We're at ${a.address}, ${a.city}.`,
        a.mapsLink ? `Map: ${a.mapsLink}` : '',
        `Open ${a.openingHours}.`,
      ]),
    },
    { title: pack.cta.title, content_text: pack.cta.text(a) },
  ]
  if (a.paymentMethods.length) {
    replies.push({ title: 'Payment options', content_text: `We accept ${a.paymentMethods.join(', ')}.` })
  }
  if (a.googleReviewLink) {
    replies.push({
      title: 'Ask for review',
      content_text: `Thank you for choosing ${a.businessName}! 🙏 A quick Google review would mean a lot to us: ${a.googleReviewLink}`,
    })
  }
  if (a.currentOffer) {
    replies.push({ title: 'Current offer', content_text: `🎉 Current offer: ${a.currentOffer}. Shall I help you with it?` })
  }
  return replies
}

/** Build the full Autopilot setup for a niche pack. */
export function buildNicheSetup(pack: NichePack, a: NicheAnswers): AutopilotSetup {
  const offeringTags = a.offerings.slice(0, 10).map((o) => ({ name: o.name.slice(0, 40), color: '#0ea5e9' }))
  const seen = new Set<string>()
  const tags = [...pack.baseTags, ...offeringTags].filter((t) => {
    const k = t.name.toLowerCase()
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
  return {
    systemPrompt: buildSystemPrompt(pack, a),
    knowledge: buildKnowledge(pack, a),
    quickReplies: buildQuickReplies(pack, a),
    pipeline: pack.pipeline,
    tags,
    templates: pack.templates(a),
  }
}
