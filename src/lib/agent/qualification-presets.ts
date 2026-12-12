import type { QualKind } from './qualification'

export interface PresetField {
  key: string
  label: string
  question: string
  kind: QualKind
  required: boolean
}

// Starting points an owner can edit. The questions are instructions to the AI
// and are written in English; the owner can reword them in any language.
export const QUALIFICATION_PRESETS = {
  clinic: [
    { key: 'treatment', label: 'Treatment', question: 'Which treatment are you interested in?', kind: 'text', required: true },
    { key: 'location', label: 'Preferred location', question: 'Which of our locations suits you best?', kind: 'text', required: true },
    { key: 'preferred_time', label: 'Preferred time', question: 'When would you like to come in? A day and a rough time is fine.', kind: 'text', required: true },
    { key: 'first_visit', label: 'First visit', question: 'Is this your first visit with us?', kind: 'yesno', required: false },
  ],
  detailing: [
    { key: 'car', label: 'Car', question: 'Which car do you have? Make and model is enough.', kind: 'text', required: true },
    { key: 'service', label: 'Service', question: 'Which service are you looking for?', kind: 'text', required: true },
    { key: 'preferred_day', label: 'Preferred day', question: 'Which day would you like to bring the car in?', kind: 'text', required: false },
  ],
  real_estate: [
    { key: 'property_type', label: 'Property type', question: 'What type of property are you looking for?', kind: 'text', required: true },
    { key: 'location', label: 'Location', question: 'Which area do you prefer?', kind: 'text', required: true },
    { key: 'budget', label: 'Budget', question: 'What budget range do you have in mind?', kind: 'text', required: true },
    { key: 'timeline', label: 'Timeline', question: 'When are you planning to buy or move?', kind: 'text', required: false },
  ],
} as const satisfies Record<string, readonly PresetField[]>

export type PresetName = keyof typeof QUALIFICATION_PRESETS
export const isPresetName = (v: unknown): v is PresetName => typeof v === 'string' && v in QUALIFICATION_PRESETS
