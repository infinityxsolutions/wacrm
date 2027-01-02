import { describe, expect, it } from 'vitest'
import { MAX_PHOTO_BYTES, parseCaptionEdit, parseMediaInput, parsePostEdit, parsePostInput, parsePublishInput, parseScheduleInput, validatePhoto } from './post-input'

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

describe('parseMediaInput', () => {
  it('uses portrait, cover and showcase by default', () => {
    expect(parseMediaInput({})).toEqual({ ok: true, value: { format: 'portrait', fit: 'cover', goal: 'showcase', topic: '', details: '' } })
  })
  it('reads the chosen values and tidies the topic', () => {
    expect(parseMediaInput({ format: 'story', fit: 'fit', goal: 'offer', topic: '  Weekend   offer ', details: 'line1\r\nline2' })).toEqual({
      ok: true,
      value: { format: 'story', fit: 'fit', goal: 'offer', topic: 'Weekend offer', details: 'line1\nline2' },
    })
  })
  it('names the failing field', () => {
    expect(parseMediaInput({ format: 'panorama' })).toEqual({ ok: false, error: 'format' })
    expect(parseMediaInput({ fit: 'stretch' })).toEqual({ ok: false, error: 'fit' })
    expect(parseMediaInput({ goal: 'spam' })).toEqual({ ok: false, error: 'goal' })
    expect(parseMediaInput({ topic: 'x'.repeat(301) })).toEqual({ ok: false, error: 'topic' })
    expect(parseMediaInput({ details: 'x'.repeat(601) })).toEqual({ ok: false, error: 'details' })
  })
})

describe('parsePostEdit', () => {
  it('accepts any of caption, hashtags and Facebook caption', () => {
    expect(parsePostEdit({ caption: ' New ', hashtags: '#a1   #b2', fb_caption: ' FB ' })).toEqual({ ok: true, value: { caption: 'New', hashtags: '#a1 #b2', fbCaption: 'FB' } })
    expect(parsePostEdit({ hashtags: '' })).toEqual({ ok: true, value: { hashtags: '' } })
  })
  it('rejects an empty body, wrong types and over-long text', () => {
    expect(parsePostEdit({})).toEqual({ ok: false, error: 'body' })
    expect(parsePostEdit(null)).toEqual({ ok: false, error: 'body' })
    expect(parsePostEdit({ caption: 5 })).toEqual({ ok: false, error: 'caption' })
    expect(parsePostEdit({ caption: 'x'.repeat(2201) })).toEqual({ ok: false, error: 'caption' })
    expect(parsePostEdit({ hashtags: 'x'.repeat(601) })).toEqual({ ok: false, error: 'hashtags' })
    expect(parsePostEdit({ fb_caption: 'x'.repeat(5001) })).toEqual({ ok: false, error: 'fb_caption' })
  })
})

describe('parseScheduleInput', () => {
  const now = new Date('2026-03-01T10:00:00Z')
  it('accepts networks and a time a few minutes to 60 days ahead, normalised to UTC', () => {
    expect(parseScheduleInput({ targets: ['instagram'], scheduled_at: '2026-03-01T16:30:00+05:30' }, now)).toEqual({ ok: true, value: { targets: ['instagram'], scheduledAt: '2026-03-01T11:00:00.000Z' } })
    expect(parseScheduleInput({ targets: ['instagram', 'facebook', 'instagram'], scheduled_at: '2026-03-05T09:00:00Z' }, now)).toMatchObject({ ok: true, value: { targets: ['instagram', 'facebook'] } })
  })
  it('rejects the past, less than two minutes away, too far ahead and nonsense', () => {
    expect(parseScheduleInput({ targets: ['instagram'], scheduled_at: '2026-02-28T09:00:00Z' }, now)).toEqual({ ok: false, error: 'scheduled_past' })
    expect(parseScheduleInput({ targets: ['instagram'], scheduled_at: '2026-03-01T10:01:00Z' }, now)).toEqual({ ok: false, error: 'scheduled_past' })
    expect(parseScheduleInput({ targets: ['instagram'], scheduled_at: '2026-06-01T10:00:00Z' }, now)).toEqual({ ok: false, error: 'scheduled_far' })
    expect(parseScheduleInput({ targets: ['instagram'], scheduled_at: 'soon' }, now)).toEqual({ ok: false, error: 'scheduled_at' })
    expect(parseScheduleInput({ targets: ['instagram'] }, now)).toEqual({ ok: false, error: 'scheduled_at' })
  })
  it('needs at least one valid network', () => {
    expect(parseScheduleInput({ targets: [], scheduled_at: '2026-03-05T09:00:00Z' }, now)).toEqual({ ok: false, error: 'targets' })
    expect(parseScheduleInput({ targets: ['tiktok'], scheduled_at: '2026-03-05T09:00:00Z' }, now)).toEqual({ ok: false, error: 'targets' })
  })
})
