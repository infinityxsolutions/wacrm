/** Messenger Send API — plain text only (v1 scope, see migration 078's header comment). */

const GRAPH_BASE = 'https://graph.facebook.com/v21.0'

export class MessengerSendError extends Error {
  constructor(
    message: string,
    public status: number,
    public body: unknown,
  ) {
    super(message)
    this.name = 'MessengerSendError'
  }
}

export async function sendMessengerText(args: {
  pageAccessToken: string
  psid: string
  text: string
}): Promise<{ messageId: string }> {
  const res = await fetch(`${GRAPH_BASE}/me/messages?access_token=${encodeURIComponent(args.pageAccessToken)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      recipient: { id: args.psid },
      message: { text: args.text },
      // Standard messaging (not promotional) — required for a reply
      // outside Messenger's 24-hour standard window in some cases; for
      // a reply within the window this is simply the default tag-free
      // send. Kept explicit for clarity rather than relying on Meta's
      // default.
      messaging_type: 'RESPONSE',
    }),
  })
  const body = await res.json()
  if (!res.ok) {
    const message = (body as { error?: { message?: string } } | null)?.error?.message ?? `Messenger send failed (${res.status})`
    throw new MessengerSendError(message, res.status, body)
  }
  return { messageId: (body as { message_id: string }).message_id }
}
