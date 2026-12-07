import type { NichePack } from './niche-pack'

// Form state for the niche packs. Text fields are plain strings while the owner
// types; lists are comma separated. Converted to and from the saved answers here
// so the page stays thin and the conversion is tested.

export interface NicheFormOffering {
  name: string
  price: string
  note: string
}

export interface NicheForm {
  businessName: string
  city: string
  address: string
  openingHours: string
  mapsLink: string
  contactPhone: string
  instagram: string
  languages: string
  paymentMethods: string
  currentOffer: string
  highlights: string
  googleReviewLink: string
  tone: 'friendly' | 'premium'
  offerings: NicheFormOffering[]
  extras: Record<string, string>
}

export const emptyNicheForm = (): NicheForm => ({
  businessName: '',
  city: '',
  address: '',
  openingHours: '',
  mapsLink: '',
  contactPhone: '',
  instagram: '',
  languages: 'English',
  paymentMethods: 'UPI, Cash, Card',
  currentOffer: '',
  highlights: '',
  googleReviewLink: '',
  tone: 'friendly',
  offerings: [{ name: '', price: '', note: '' }],
  extras: {},
})

const splitList = (s: string) =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)

/** Answers in the shape the API expects. Blank offering rows are dropped. */
export function nicheToAnswers(f: NicheForm) {
  const { languages, paymentMethods, offerings, ...rest } = f
  return {
    ...rest,
    languages: splitList(languages),
    paymentMethods: splitList(paymentMethods),
    offerings: offerings.filter((o) => o.name.trim() !== ''),
  }
}

/** Rebuild the form from saved answers, tolerating missing or malformed fields. */
export function nicheFromAnswers(pack: NichePack, a: Record<string, unknown>): NicheForm {
  const str = (k: string) => (typeof a[k] === 'string' ? (a[k] as string) : '')
  const strList = (k: string, fallback: string) => (Array.isArray(a[k]) ? (a[k] as string[]).join(', ') : fallback)
  const rawExtras = (a.extras && typeof a.extras === 'object' ? a.extras : {}) as Record<string, unknown>
  const extras: Record<string, string> = {}
  for (const f of pack.extraFields) {
    if (typeof rawExtras[f.key] === 'string') extras[f.key] = rawExtras[f.key] as string
  }
  const offerings: NicheFormOffering[] = []
  for (const raw of Array.isArray(a.offerings) ? a.offerings : []) {
    const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    if (typeof o.name !== 'string') continue
    offerings.push({
      name: o.name,
      price: typeof o.price === 'string' ? o.price : '',
      note: typeof o.note === 'string' ? o.note : '',
    })
  }
  return {
    businessName: str('businessName'),
    city: str('city'),
    address: str('address'),
    openingHours: str('openingHours'),
    mapsLink: str('mapsLink'),
    contactPhone: str('contactPhone'),
    instagram: str('instagram'),
    languages: strList('languages', 'English'),
    paymentMethods: strList('paymentMethods', ''),
    currentOffer: str('currentOffer'),
    highlights: str('highlights'),
    googleReviewLink: str('googleReviewLink'),
    tone: a.tone === 'premium' ? 'premium' : 'friendly',
    offerings: offerings.length ? offerings : emptyNicheForm().offerings,
    extras,
  }
}
