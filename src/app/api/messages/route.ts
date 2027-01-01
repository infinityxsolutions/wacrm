import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { loadChats } from '@/lib/messages/load'
import { countChats } from '@/lib/messages/unified'

/** GET /api/messages (any member): WhatsApp, Instagram, Messenger and comments in one list. `?counts=1` leaves the list out. */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const chats = await loadChats(supabase, accountId)
    const counts = countChats(chats)
    if (new URL(request.url).searchParams.get('counts') === '1') {
      // The ids let the menu tell a new handover from one it has already announced.
      const waiting = chats.filter((c) => c.state === 'needs_person')
      return NextResponse.json({ counts, needsPerson: waiting.map(({ channel, id, name, href, at }) => ({ channel, id, name, href, at })) })
    }
    return NextResponse.json({ counts, chats })
  } catch (err) {
    return toErrorResponse(err)
  }
}
