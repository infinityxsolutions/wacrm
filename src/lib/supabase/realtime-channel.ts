/**
 * Realtime channel names must be unique per subscription.
 *
 * `supabase.removeChannel()` is asynchronous. When a component unmounts and
 * remounts straight away, `supabase.channel(sameName)` returns the old,
 * still-subscribed channel, and adding `postgres_changes` listeners to it
 * throws "cannot add postgres_changes callbacks ... after subscribe()",
 * which crashes the whole page.
 *
 * Always build the name with this helper instead of passing a literal to
 * `supabase.channel(...)`. A test (realtime-channel.test.ts) enforces this.
 */
export function uniqueChannelName(base: string): string {
  return `${base}:${crypto.randomUUID()}`;
}
