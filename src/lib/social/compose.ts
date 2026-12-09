import sharp, { type OverlayOptions, type Sharp } from 'sharp'

export const CANVAS_WIDTH = 1080
export const CANVAS_HEIGHT = 1350
const PANEL_HEIGHT = CANVAS_HEIGHT / 2

export class ImageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ImageError'
  }
}

export interface ComposeOptions {
  /** Draw "BEFORE" and "AFTER" labels on the panels. */
  labels: boolean
  /** The studio's logo (any image), drawn bottom-right on a light plate. Null for none. */
  logo: Buffer | null
  /** A TTF used for the labels, so text renders even where the server has no fonts installed. */
  fontFile: string
}

/** Open a photo, apply its EXIF rotation, and refuse anything that is not a plain still image. */
async function open(buf: Buffer): Promise<Sharp> {
  try {
    const image = sharp(buf, { limitInputPixels: 120_000_000 }).rotate()
    const meta = await image.metadata()
    if (!meta.width || !meta.height || !['jpeg', 'png', 'webp'].includes(meta.format ?? '')) {
      throw new ImageError('unsupported')
    }
    return image
  } catch (err) {
    if (err instanceof ImageError) throw err
    throw new ImageError('unreadable')
  }
}

/** A stored original: upright, at most 2000px on the long edge, JPEG. */
export async function prepareOriginal(buf: Buffer): Promise<Buffer> {
  const image = await open(buf)
  return image
    .resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 88, mozjpeg: true })
    .toBuffer()
}

/** A small copy for the vision model: 1024px on the long edge keeps the token cost low. */
export async function visionCopy(buf: Buffer): Promise<Buffer> {
  const image = await open(buf)
  return image
    .resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 80 })
    .toBuffer()
}

async function label(word: string, fontFile: string): Promise<{ input: Buffer; width: number; height: number }> {
  const textPng = await sharp({
    text: {
      text: `<span foreground="white" weight="bold" letter_spacing="2048">${word}</span>`,
      font: 'Geist',
      fontfile: fontFile,
      rgba: true,
      dpi: 220,
    },
  })
    .png()
    .toBuffer()
  const meta = await sharp(textPng).metadata()
  const textW = meta.width ?? 0
  const textH = meta.height ?? 0
  const padX = 26
  const padY = 14
  const width = textW + padX * 2
  const height = textH + padY * 2
  const plate = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" rx="${Math.round(height / 2)}" fill="#000000" fill-opacity="0.62"/></svg>`,
  )
  const input = await sharp(plate)
    .composite([{ input: textPng, left: padX, top: padY }])
    .png()
    .toBuffer()
  return { input, width, height }
}

/**
 * One 1080x1350 (4:5) image: the before photo on top, the after photo below,
 * with optional BEFORE/AFTER labels and the studio logo. No other text is
 * ever drawn, so nothing on the image can make a claim.
 */
export async function composeBeforeAfter(before: Buffer, after: Buffer, options: ComposeOptions): Promise<Buffer> {
  const panel = async (buf: Buffer) =>
    (await open(buf)).resize({ width: CANVAS_WIDTH, height: PANEL_HEIGHT, fit: 'cover', position: 'attention' }).toBuffer()
  const [top, bottom] = await Promise.all([panel(before), panel(after)])

  const layers: OverlayOptions[] = [
    { input: top, left: 0, top: 0 },
    { input: bottom, left: 0, top: PANEL_HEIGHT },
  ]

  if (options.labels) {
    const [b, a] = await Promise.all([label('BEFORE', options.fontFile), label('AFTER', options.fontFile)])
    layers.push({ input: b.input, left: 28, top: 28 })
    layers.push({ input: a.input, left: 28, top: PANEL_HEIGHT + 28 })
  }

  if (options.logo) {
    const logo = await (await open(options.logo))
      .resize({ width: 240, height: 70, fit: 'inside', withoutEnlargement: false })
      .png()
      .toBuffer()
    const meta = await sharp(logo).metadata()
    const lw = meta.width ?? 240
    const lh = meta.height ?? 70
    const plateW = lw + 36
    const plateH = lh + 28
    const plate = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${plateW}" height="${plateH}"><rect width="${plateW}" height="${plateH}" rx="16" fill="#ffffff" fill-opacity="0.9"/></svg>`,
    )
    const plated = await sharp(plate).composite([{ input: logo, left: 18, top: 14 }]).png().toBuffer()
    layers.push({ input: plated, left: CANVAS_WIDTH - plateW - 28, top: CANVAS_HEIGHT - plateH - 28 })
  }

  return sharp({ create: { width: CANVAS_WIDTH, height: CANVAS_HEIGHT, channels: 3, background: '#111111' } })
    .composite(layers)
    .jpeg({ quality: 90, mozjpeg: true })
    .toBuffer()
}
