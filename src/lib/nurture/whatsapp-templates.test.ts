import { describe, expect, it } from 'vitest'
import { detailsFrom, firstNameOf } from './lead-details'
import { pickFollowUpTemplate, type TemplateRow } from './whatsapp-templates'
import type { NudgeKind } from './engine'

const row = (name: string, body_text: string, over: Partial<TemplateRow> = {}): TemplateRow => ({
  name, body_text, language: 'en', status: 'APPROVED', header_type: null, header_content: null, buttons: null, ...over,
})
const dentix = [
  row('consultation_follow_up', 'Hi {{1}}, thanks for asking about {{2}} at Dentix.'),
  row('lead_follow_up', 'Hi {{1}}, just checking in on your enquiry at Dentix.'),
  row('checkup_recall', 'Hi {{1}}, it has been a while since your last visit.'),
]
const gloss = [
  row('quote_follow_up', 'Hi {{1}}, thanks for asking about {{2}} for your {{3}}.'),
  row('lead_follow_up', 'Hi {{1}}, checking in on your {{2}} enquiry.'),
  row('maintenance_reminder', "Hi {{1}}, it's been a while since your {{2}} was detailed."),
  row('current_offer', 'Hi {{1}}, special offer.'),
]
const KINDS: NudgeKind[] = ['soft_check_in', 'value_content', 'offer', 'final_call']
const known = { name: 'Asha', service: 'PPF', car: 'Creta' }
const unknown = { name: 'there', service: null, car: null }

describe('pickFollowUpTemplate', () => {
  it("uses the business's own template with every detail filled in", () => {
    expect(pickFollowUpTemplate('soft_check_in', dentix, { ...known, service: 'braces or aligners' }, true)).toEqual({
      templateName: 'consultation_follow_up', language: 'en', params: ['Asha', 'braces or aligners'],
      text: 'Hi Asha, thanks for asking about braces or aligners at Dentix.',
    })
    expect(pickFollowUpTemplate('soft_check_in', gloss, known, true)?.params).toEqual(['Asha', 'PPF', 'Creta'])
  })

  it('falls back to one it can fill, and never guesses a detail', () => {
    expect(pickFollowUpTemplate('soft_check_in', dentix, unknown, true)?.templateName).toBe('lead_follow_up')
    expect(pickFollowUpTemplate('soft_check_in', gloss, { ...known, car: null }, true)).toMatchObject({ templateName: 'lead_follow_up', params: ['Asha', 'PPF'] })
    expect(pickFollowUpTemplate('soft_check_in', gloss, unknown, true)?.templateName).toBe('current_offer')
  })

  it.each(KINDS)('never tells a lead they were already a customer (%s)', (kind) => {
    for (const set of [dentix, gloss]) {
      expect(pickFollowUpTemplate(kind, set, known, true)?.text).not.toMatch(/been a while/)
    }
  })

  it('only checks in with someone who never replied', () => {
    expect(pickFollowUpTemplate('offer', dentix, known, false)?.templateName).toBe('lead_follow_up')
    expect(pickFollowUpTemplate('offer', gloss, unknown, false)).toBeNull()
  })

  it('sends nothing without a usable approved template', () => {
    expect(pickFollowUpTemplate('offer', [], known, true)).toBeNull()
    for (const bad of [
      row('lead_follow_up', 'Hi {{1}}', { status: 'PENDING' }),
      row('lead_follow_up', 'Hi {{1}}', { header_type: 'IMAGE' }),
      row('lead_follow_up', 'Hi {{1}}', { buttons: [{ url: 'https://x/{{1}}' }] }),
      row('lead_follow_up', 'Hi {{1}} {{2}} {{3}}'),
      row('lead_follow_up', 'Hi {{name}}'),
    ]) expect(pickFollowUpTemplate('final_call', [bad], known, true)).toBeNull()
  })
})

describe('lead details', () => {
  it.each([['Asha Rao', 'Asha'], ['रवि कुमार', 'रवि'], ['917411567514', 'there'], ['nk2600761', 'there'], ['', 'there'], [null, 'there']])(
    'first name of %s is %s', (name, want) => expect(firstNameOf(name)).toBe(want),
  )

  it('reads the saved answers and ignores vague ones', () => {
    expect(detailsFrom('Asha', { concern: 'Braces or aligners' }).service).toBe('braces or aligners')
    expect(detailsFrom('Asha', { service: 'PPF', car: 'Hyundai\nCreta' })).toEqual({ name: 'Asha', service: 'PPF', car: 'Hyundai Creta' })
    expect(detailsFrom('Asha', { concern: 'Something else' }).service).toBeNull()
    expect(detailsFrom('Asha', { service: 'x'.repeat(61) }).service).toBeNull()
  })
})
