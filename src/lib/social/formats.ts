import sharp from 'sharp'

// ============================================================
// The sizes a post can be prepared at. Instagram feed photos must sit between 4:5
// and 1.91:1; a story is 9:16. Everything is exported as JPEG, which both networks
// accept everywhere. "Cover" fills the frame and crops toward what matters; "fit"
// keeps the whole photo on a blurred copy of itself, so nothing is cut off.
// ============================================================

export { FIT_MODES, FORMAT_SIZE, MAX_CAROUSEL_PHOTOS, MIN_CAROUSEL_PHOTOS, POST_FORMATS, isFitMode, isPostFormat, type FitMode, type PostFormat } from './kinds'
import { FORMAT_SIZE, type FitMode, type PostFormat } from './kinds'

export class FormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FormatError'
  }
}

async function open(buf: Buffer) {
  try {
    const image = sharp(buf, { limitInputPixels: 120_000_000 }).rotate()
    const meta = await image.metadata()
    if (!meta.width || !meta.height || !['jpeg', 'png', 'webp'].includes(meta.format ?? '')) throw new FormatError('unsupported')
    return image
  } catch (err) {
    if (err instanceof FormatError) throw err
    throw new FormatError('unreadable')
  }
}

/** One photo prepared at a format's exact size. */
export async function prepareForFormat(buf: Buffer, format: PostFormat, fit: FitMode): Promise<Buffer> {
  const { width, height } = FORMAT_SIZE[format]
  const source = await (await open(buf)).flatten({ background: '#ffffff' }).toBuffer()
  if (fit === 'cover') {
    return sharp(source).resize({ width, height, fit: 'cover', position: sharp.strategy.attention }).jpeg({ quality: 88, mozjpeg: true }).toBuffer()
  }
  const background = await sharp(source).resize({ width, height, fit: 'cover' }).blur(40).modulate({ brightness: 0.8 }).toBuffer()
  const foreground = await sharp(source).resize({ width, height, fit: 'inside', withoutEnlargement: false }).toBuffer()
  return sharp(background).composite([{ input: foreground, gravity: 'centre' }]).jpeg({ quality: 88, mozjpeg: true }).toBuffer()
}

/** A small copy for the vision model, so the cost stays low however many photos there are. */
export async function visionThumb(buf: Buffer): Promise<Buffer> {
  const image = await open(buf)
  return image
    .resize({ width: 768, height: 768, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 78 })
    .toBuffer()
}
