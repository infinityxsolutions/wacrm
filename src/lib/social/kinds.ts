// Pure values shared by the server and the page. No image library here, so the browser can import it.

export const POST_FORMATS = ['square', 'portrait', 'landscape', 'story'] as const
export type PostFormat = (typeof POST_FORMATS)[number]
export const FIT_MODES = ['cover', 'fit'] as const
export type FitMode = (typeof FIT_MODES)[number]
export const POST_GOALS = ['showcase', 'offer', 'tip', 'announcement', 'testimonial'] as const
export type PostGoal = (typeof POST_GOALS)[number]

export const FORMAT_SIZE: Record<PostFormat, { width: number; height: number }> = {
  square: { width: 1080, height: 1080 },
  portrait: { width: 1080, height: 1350 },
  landscape: { width: 1080, height: 566 },
  story: { width: 1080, height: 1920 },
}

export const MAX_CAROUSEL_PHOTOS = 10
export const MIN_CAROUSEL_PHOTOS = 2

export const isPostFormat = (v: unknown): v is PostFormat => typeof v === 'string' && (POST_FORMATS as readonly string[]).includes(v)
export const isFitMode = (v: unknown): v is FitMode => typeof v === 'string' && (FIT_MODES as readonly string[]).includes(v)
export const isPostGoal = (v: unknown): v is PostGoal => typeof v === 'string' && (POST_GOALS as readonly string[]).includes(v)
