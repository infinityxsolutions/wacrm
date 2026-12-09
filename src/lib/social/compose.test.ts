import path from 'node:path'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { CANVAS_HEIGHT, CANVAS_WIDTH, composeBeforeAfter, ImageError, prepareOriginal, visionCopy } from './compose'

const fontFile = path.join(process.cwd(), 'public', 'fonts', 'Geist-Regular.ttf')
const solid = (w: number, h: number, color: string, format: 'jpeg' | 'png' | 'webp' = 'jpeg') =>
  sharp({ create: { width: w, height: h, channels: 3, background: color } })[format]().toBuffer()

describe('composeBeforeAfter', () => {
  it('makes one 1080x1350 jpeg from two differently shaped photos', async () => {
    const out = await composeBeforeAfter(await solid(3000, 2000, '#803030'), await solid(600, 900, '#308030', 'png'), { labels: true, logo: null, fontFile })
    const meta = await sharp(out).metadata()
    expect([meta.format, meta.width, meta.height]).toEqual(['jpeg', CANVAS_WIDTH, CANVAS_HEIGHT])
  })

  it('puts the before photo on top and the after photo below', async () => {
    const out = await composeBeforeAfter(await solid(800, 600, '#ff0000'), await solid(800, 600, '#0000ff'), { labels: false, logo: null, fontFile })
    const { data, info } = await sharp(out).raw().toBuffer({ resolveWithObject: true })
    const px = (x: number, y: number) => [data[(y * info.width + x) * info.channels]!, data[(y * info.width + x) * info.channels + 2]!]
    expect(px(540, 300)[0]).toBeGreaterThan(200) // top: red
    expect(px(540, 1000)[1]).toBeGreaterThan(200) // bottom: blue
  })

  it('draws the labels and the logo only when asked', async () => {
    const before = await solid(800, 600, '#202020')
    const after = await solid(800, 600, '#202020')
    const plain = await composeBeforeAfter(before, after, { labels: false, logo: null, fontFile })
    const labelled = await composeBeforeAfter(before, after, { labels: true, logo: null, fontFile })
    const logo = await composeBeforeAfter(before, after, { labels: false, logo: await solid(300, 90, '#ffffff', 'png'), fontFile })
    expect(labelled.equals(plain)).toBe(false)
    expect(logo.equals(plain)).toBe(false)
  })

  it('rejects files that are not images', async () => {
    await expect(composeBeforeAfter(Buffer.from('not an image'), await solid(10, 10, '#000'), { labels: false, logo: null, fontFile })).rejects.toBeInstanceOf(ImageError)
  })
})

describe('prepareOriginal and visionCopy', () => {
  it('limits the long edge and never enlarges', async () => {
    const big = await prepareOriginal(await solid(5000, 3000, '#808080'))
    expect((await sharp(big).metadata()).width).toBe(2000)
    const small = await prepareOriginal(await solid(300, 200, '#808080'))
    expect((await sharp(small).metadata()).width).toBe(300)
    expect((await sharp(await visionCopy(big)).metadata()).width).toBe(1024)
  })

  it('applies the EXIF rotation', async () => {
    const rotated = await sharp(await solid(400, 200, '#808080')).withMetadata({ orientation: 6 }).jpeg().toBuffer()
    const out = await sharp(await prepareOriginal(rotated)).metadata()
    expect([out.width, out.height]).toEqual([200, 400])
  })

  it('rejects unsupported and corrupt input', async () => {
    await expect(prepareOriginal(Buffer.from('nope'))).rejects.toBeInstanceOf(ImageError)
    const gif = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#fff' } }).gif().toBuffer()
    await expect(prepareOriginal(gif)).rejects.toBeInstanceOf(ImageError)
  })
})
