// ============================================================
// Every channel's chats in one shape, and which of them need a person.
// Pure rules, no I/O. Loading lives in ./load.ts.
// ============================================================

export const CHAT_CHANNELS = ['whatsapp', 'instagram', 'messenger', 'facebook_comment'] as const
export type ChatChannel = (typeof CHAT_CHANNELS)[number]

export const CHAT_FILTERS = ['needs_person', 'waiting', 'all'] as const
export type ChatFilter = (typeof CHAT_FILTERS)[number]

/** Why a person is needed. */
export type ChatReason = 'handed_off' | 'ai_off' | 'no_reply'

export interface ChatItem {
  channel: ChatChannel
  id: string
  name: string | null
  preview: string | null
  /** A public comment, on Instagram or Facebook, not a private message. */
  isComment: boolean
  /** When the customer last wrote, or the last activity once answered. */
  at: string
  state: 'needs_person' | 'waiting' | 'answered'
  reason: ChatReason | null
  /** The note the AI left when it handed the chat over. */
  note: string | null
  /** False once Meta no longer allows a free reply. */
  canReply: boolean
  href: string
}

export interface ChatCounts {
  needsPerson: number
  waiting: number
  byChannel: Partial<Record<ChatChannel | 'comments', number>>
}

/** The AI answers within seconds, so after this long nobody is going to unless a person does. */
export const AI_GRACE_MS = 10 * 60 * 1000
const WINDOW_MS = 24 * 60 * 60 * 1000
export const COMMENT_MARK = '💬 Comment:'

export interface ChatFacts {
  channel: ChatChannel
  id: string
  name: string | null
  preview: string | null
  isComment?: boolean
  lastActivityAt: string
  /** Null once someone, or the AI, answered the customer's last message. */
  waitingSince: string | null
  handledAt: string | null
  aiOff: boolean
  handoffNote?: string | null
  handedOff?: boolean
  /** Where to answer, when it is not this app. */
  href?: string
}

const time = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() : 0)

/** A comment such as "😍" says nothing that needs an answer. */
export function isOnlyReaction(text: string | null): boolean {
  const words = (text ?? '').replace(COMMENT_MARK, '').trim()
  return words.length > 0 && !/[\p{L}\p{N}?]/u.test(words)
}

export function chatHref(channel: ChatChannel, id: string): string {
  switch (channel) {
    case 'whatsapp':
      return `/inbox?c=${id}`
    case 'instagram':
      return `/instagram?c=${id}`
    case 'messenger':
      return `/messenger?c=${id}`
    default:
      return '/notifications'
  }
}

export function toChatItem(f: ChatFacts, now: number): ChatItem {
  const open =
    f.waitingSince !== null &&
    time(f.handledAt) < time(f.waitingSince) &&
    !(f.isComment && isOnlyReaction(f.preview))
  const handedOff = f.handedOff ?? !!f.handoffNote
  const reason: ChatReason | null = !open
    ? null
    : handedOff
      ? 'handed_off'
      : f.aiOff
        ? 'ai_off'
        : now - time(f.waitingSince) > AI_GRACE_MS
          ? 'no_reply'
          : null
  return {
    channel: f.channel,
    id: f.id,
    name: f.name,
    preview: f.preview,
    isComment: !!f.isComment,
    at: open && f.waitingSince ? f.waitingSince : f.lastActivityAt,
    state: !open ? 'answered' : reason ? 'needs_person' : 'waiting',
    reason,
    note: open ? (f.handoffNote ?? null) : null,
    // A public comment can be answered at any time.
    canReply: !!f.isComment || now - time(f.waitingSince ?? f.lastActivityAt) < WINDOW_MS,
    href: f.href ?? chatHref(f.channel, f.id),
  }
}

/** Chats that can still be answered come first, longest wait on top. Answered ones: newest first. */
export function sortChats(items: ChatItem[]): ChatItem[] {
  const rank = (c: ChatItem) => (c.state === 'answered' ? 2 : c.canReply ? 0 : 1)
  return [...items].sort((a, b) => rank(a) - rank(b) || (rank(a) === 2 ? time(b.at) - time(a.at) : time(a.at) - time(b.at)))
}

export function countChats(items: ChatItem[]): ChatCounts {
  const counts: ChatCounts = { needsPerson: 0, waiting: 0, byChannel: {} }
  for (const c of items) {
    if (c.state === 'waiting') counts.waiting++
    if (c.state !== 'needs_person') continue
    counts.needsPerson++
    counts.byChannel[c.channel] = (counts.byChannel[c.channel] ?? 0) + 1
    if (c.isComment) counts.byChannel.comments = (counts.byChannel.comments ?? 0) + 1
  }
  return counts
}

export type ChannelTab = ChatChannel | 'comments' | 'every'

export function filterChats(items: ChatItem[], filter: ChatFilter, tab: ChannelTab): ChatItem[] {
  return items.filter(
    (c) =>
      (filter === 'all' || c.state === filter) &&
      (tab === 'every' || (tab === 'comments' ? c.isComment : c.channel === tab)),
  )
}

export function parseChatFilter(raw: string | null): ChatFilter {
  return (CHAT_FILTERS as readonly string[]).includes(raw ?? '') ? (raw as ChatFilter) : 'needs_person'
}
