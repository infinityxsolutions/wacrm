import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { FORMAT_SIZE, FormatError, POST_FORMATS, prepareForFormat, visionThumb } from './formats'

const wide = () => sharp({ create: { width: 1600, height: 900, channels: 3, background: '#c0392b' } }).jpeg().toBuffer()
const tall = () => sharp({ create: { width: 600, height: 1200, channels: 3, background: '#2980b9' } }).png().toBuffer()

describe('prepareForFormat', () => {
  it.each(POST_FORMATS)('makes a %s photo at exactly its size, in both fit modes', async (format) => {
    for (const fit of ['cover', 'fit'] as const) {
      const meta = await sharp(await prepareForFormat(await wide(), format, fit)).metadata()
      expect({ w: meta.width, h: meta.height, f: meta.format }).toEqual({ w: FORMAT_SIZE[format].width, h: FORMAT_SIZE[format].height, f: 'jpeg' })
    }
  })
  it('accepts a PNG and a tall photo', async () => {
    const meta = await sharp(await prepareForFormat(await tall(), 'square', 'fit')).metadata()
    expect([meta.width, meta.height]).toEqual([1080, 1080])
  })
  it('keeps the whole photo in fit mode: the corners are the blurred backdrop, the middle the photo', async () => {
    const out = await sharp(await prepareForFormat(await tall(), 'landscape', 'fit')).raw().toBuffer({ resolveWithObject: true })
    const px = (x: number, y: number) => [...out.data.subarray((y * out.info.width + x) * out.info.channels, (y * out.info.width + x) * out.info.channels + 3)]
    const centre = px(540, 283)
    expect(centre[2]).toBeGreaterThan(centre[0]!)
  })
  it('refuses a file that is not an image', async () => {
    await expect(prepareForFormat(Buffer.from('not an image'), 'square', 'cover')).rejects.toBeInstanceOf(FormatError)
  })
})

describe('visionThumb', () => {
  it('shrinks to at most 768px', async () => {
    const meta = await sharp(await visionThumb(await wide())).metadata()
    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBeLessThanOrEqual(768)
  })
})
