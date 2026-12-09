import { describe, expect, it } from 'vitest'
import { MAX_PHOTO_BYTES, parseCaptionEdit, parsePostInput, parsePublishInput, validatePhoto } from './post-input'

describe('parsePostInput', () => {
  it('accepts a normal post and defaults the overlays', () => {
    const r = parsePostInput({ service: ' Ceramic  coating ', vehicle: 'Hyundai Creta', details: 'Done in 2 days' })
    expect(r).toEqual({
      ok: true,
      value: { service: 'Ceramic coating', vehicle: 'Hyundai Creta', details: 'Done in 2 days', overlayLabels: true, overlayLogo: false },
    })
  })

  it('reads the overlay switches from form strings', () => {
    const r = parsePostInput({ service: 'PPF', overlay_labels: 'false', overlay_logo: 'true' })
    expect(r.ok && r.value.overlayLabels).toBe(false)
    expect(r.ok && r.value.overlayLogo).toBe(true)
  })

  it('rejects a missing service and over-long fields, naming the field', () => {
    expect(parsePostInput({ service: '  ' })).toEqual({ ok: false, error: 'service' })
    expect(parsePostInput({ service: 'x'.repeat(101) })).toEqual({ ok: false, error: 'service' })
    expect(parsePostInput({ service: 'ok', vehicle: 'v'.repeat(101) })).toEqual({ ok: false, error: 'vehicle' })
    expect(parsePostInput({ service: 'ok', details: 'd'.repeat(601) })).toEqual({ ok: false, error: 'details' })
  })

  it('accepts the exact boundaries', () => {
    expect(parsePostInput({ service: 'x'.repeat(100), vehicle: 'v'.repeat(100), details: 'd'.repeat(600) }).ok).toBe(true)
  })

  it('ignores non-string values', () => {
    expect(parsePostInput({ service: 5 })).toEqual({ ok: false, error: 'service' })
  })
})

describe('validatePhoto', () => {
  it('accepts jpeg, png and webp up to the limit', () => {
    for (const type of ['image/jpeg', 'image/png', 'image/webp']) expect(validatePhoto({ type, size: MAX_PHOTO_BYTES }).ok).toBe(true)
  })
  it('rejects missing, empty, wrong-type and oversized files', () => {
    expect(validatePhoto(null)).toEqual({ ok: false, error: 'missing' })
    expect(validatePhoto({ type: 'image/jpeg', size: 0 })).toEqual({ ok: false, error: 'missing' })
    expect(validatePhoto({ type: 'image/gif', size: 10 })).toEqual({ ok: false, error: 'type' })
    expect(validatePhoto({ type: 'application/pdf', size: 10 })).toEqual({ ok: false, error: 'type' })
    expect(validatePhoto({ type: 'image/jpeg', size: MAX_PHOTO_BYTES + 1 })).toEqual({ ok: false, error: 'size' })
  })
})

describe('parsePublishInput', () => {
  it('accepts one or both networks, once each', () => {
    expect(parsePublishInput({ targets: ['instagram', 'facebook', 'instagram'] })).toEqual({ ok: true, value: { targets: ['instagram', 'facebook'], caption: null } })
  })
  it('takes an edited caption and trims it', () => {
    expect(parsePublishInput({ targets: ['facebook'], caption: '  hi  ' })).toEqual({ ok: true, value: { targets: ['facebook'], caption: 'hi' } })
  })
  it('rejects bad bodies, unknown networks, and empty or over-long captions', () => {
    expect(parsePublishInput(null).ok).toBe(false)
    expect(parsePublishInput({ targets: [] }).ok).toBe(false)
    expect(parsePublishInput({ targets: ['tiktok'] }).ok).toBe(false)
    expect(parsePublishInput({ targets: ['instagram'], caption: '   ' }).ok).toBe(false)
    expect(parsePublishInput({ targets: ['instagram'], caption: 'x'.repeat(2201) }).ok).toBe(false)
    expect(parsePublishInput({ targets: ['instagram'], caption: 5 }).ok).toBe(false)
  })
})

describe('parseCaptionEdit', () => {
  it('trims, allows an empty draft, and caps at 2,200', () => {
    expect(parseCaptionEdit({ caption: ' hello ' })).toEqual({ ok: true, value: 'hello' })
    expect(parseCaptionEdit({ caption: '' })).toEqual({ ok: true, value: '' })
    expect(parseCaptionEdit({ caption: 'x'.repeat(2201) }).ok).toBe(false)
    expect(parseCaptionEdit({}).ok).toBe(false)
  })
})
