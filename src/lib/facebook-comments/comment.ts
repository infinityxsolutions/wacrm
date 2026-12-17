// ============================================================
// Facebook Page comments, as the `feed` webhook delivers them, and the safety check every
// public AI reply must pass before it is posted. Pure functions, no network.
// ============================================================

export interface FeedValue {
  item?: string
  verb?: string
  comment_id?: string
  post_id?: string
  parent_id?: string
  message?: string
  from?: { id?: string; name?: string }
}

export interface PageComment {
  commentId: string
  postId: string
  commenterId: string
  commenterName: string
  message: string
}

export type ParseResult = { ok: true; comment: PageComment } | { ok: false; reason: string }

const MESSAGE_MAX = 1000

/**
 * Reads one `feed` change. Only a new, top-level, text comment written by someone other than the
 * Page itself is worth answering; everything else is skipped with a plain reason.
 */
export function parseFeedComment(pageId: string, value: FeedValue | null | undefined): ParseResult {
  const v = value ?? {}
  if (v.item !== 'comment') return { ok: false, reason: 'not a comment' }
  if (v.verb !== 'add') return { ok: false, reason: 'not a new comment' }
  if (!v.comment_id || !v.post_id) return { ok: false, reason: 'missing ids' }
  const commenterId = v.from?.id ?? ''
  if (!commenterId) return { ok: false, reason: 'no commenter' }
  if (commenterId === pageId) return { ok: false, reason: "the Page's own comment" }
  if (v.parent_id && v.parent_id !== v.post_id) return { ok: false, reason: 'a reply inside a thread' }
  const message = (v.message ?? '').trim()
  if (!message) return { ok: false, reason: 'no text (photo, sticker or like)' }
  return {
    ok: true,
    comment: {
      commentId: v.comment_id,
      postId: v.post_id,
      commenterId,
      commenterName: (v.from?.name ?? '').slice(0, 120),
      message: message.slice(0, MESSAGE_MAX),
    },
  }
}

export const PUBLIC_REPLY_MAX = 400

const URL_RE = /https?:\/\/|www\./i
const EMAIL_RE = /\S+@\S+\.\S+/
const PHONE_RE = /\d[\d\s().-]{7,}\d/
// A rupee or dollar amount written either way round: "Rs 9,999", "₹9999", "9999 rupees", "9,999/-".
const AMOUNT_RE = /(?:₹|\brs\.?|\binr|\$)\s*\d|\d[\d,.]*\s*(?:₹|\brs\b|\binr\b|rupees?|\/-|\$)/i

export type PublicReplyCheck = { ok: true; text: string } | { ok: false; reason: string }

/**
 * A public reply is read by everyone, so it never carries a price, a phone number, an email or a
 * link. Prices are the owner's to negotiate in private: the private minimum cannot be enforced on
 * a public thread, so no amount is allowed at all. Anything that fails is held, not edited.
 */
export function checkPublicReply(raw: string): PublicReplyCheck {
  const text = raw.replace(/\s+/g, ' ').trim()
  if (!text) return { ok: false, reason: 'the reply was empty' }
  if (text.length > PUBLIC_REPLY_MAX) return { ok: false, reason: 'the reply was too long' }
  if (URL_RE.test(text)) return { ok: false, reason: 'the reply had a link' }
  if (EMAIL_RE.test(text)) return { ok: false, reason: 'the reply had an email address' }
  if (AMOUNT_RE.test(text)) return { ok: false, reason: 'the reply had a price' }
  if (PHONE_RE.test(text)) return { ok: false, reason: 'the reply had a number that looks like a phone number' }
  return { ok: true, text }
}

/** Extra rules appended to the shared AI prompt for a public comment reply. */
export const PUBLIC_COMMENT_RULES =
  'This is a PUBLIC comment on a Facebook post, not a private chat. Write one or two short, friendly sentences in the commenter\'s language. ' +
  'Thank them or answer the general question briefly, then invite them to message the Page for details. ' +
  'Never write a price, discount, phone number, email address or link in a public reply, even if the knowledge base has one. ' +
  'Do not argue, and do not repeat insults. If the comment is a complaint, a refund or damage claim, spam, or not about the business, reply with exactly [[HANDOFF]] and nothing else.'
