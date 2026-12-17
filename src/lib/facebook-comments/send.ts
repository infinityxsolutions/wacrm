/** Posts a public reply under a Facebook Page comment (needs pages_manage_engagement on the Page token). */

const GRAPH_BASE = 'https://graph.facebook.com/v21.0'

export class CommentReplyError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message)
    this.name = 'CommentReplyError'
  }
}

export async function replyToFacebookComment(args: { pageAccessToken: string; commentId: string; text: string }): Promise<{ id: string }> {
  const res = await fetch(`${GRAPH_BASE}/${encodeURIComponent(args.commentId)}/comments?access_token=${encodeURIComponent(args.pageAccessToken)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: args.text }),
  })
  const body = (await res.json().catch(() => null)) as { id?: string; error?: { message?: string } } | null
  if (!res.ok || !body?.id) {
    throw new CommentReplyError(body?.error?.message ?? `Facebook comment reply failed (${res.status})`, res.status)
  }
  return { id: body.id }
}
