# GrowthXAi: handoff for a new Claude session

Paste this whole file as your first message in the new session, or save it in the repo as `docs/HANDOFF.md` and tell Claude to read it. It holds no passwords or keys. Never put those in chat or in the repo.

## What this is
GrowthXAi is a multi-tenant WhatsApp, Instagram and Facebook CRM with a controlled agentic AI that captures leads and converts them to sales. It is a fork of `infinityxsolutions/wacrm`. Live at https://growthxai.adonaidigitals.com (Railway). Stack: Next.js 16 (breaking changes: read `node_modules/next/dist/docs/` before writing code), Supabase (Postgres, RLS), Railway.

- Main client account: **Gloss Garage** (car detailing, Facebook Page 1834543266795457). The user's own business is Adonai Digitals.
- One Meta app (GrowthXAi, App ID 1194508892671090) serves all accounts. Meta app review is done.
- For Gloss Garage, say "detailing studio", never "clinic", in anything user-facing. (Dentix, a dental clinic, is a separate sub-account where "clinic" is correct.)
- Contact details used in sales material: shyam@adonaidigitals.com, +91 88865 54446.

## How I (the user) want you to work
- Commit and push only on development branches. **Ask before merging to `main`.** I reply "merge it". Do not open pull requests unless I ask.
- After each merge, tell me: wait for Railway **Active**, run `git pull`, then `npx supabase db push --remote --yes`, and how to test it.
- Be honest about what is tested and what is not. Say plainly when something has never run against the real Meta, Plivo or Razorpay.
- Never ask me to paste secrets. Razorpay keys live in Railway only.
- AI call rules I approved: message first with the reason and benefit; the call opens by saying it is an AI; call only people who gave a number; hours about 9am to 8pm; there is an opt-out; quote only from the price list and knowledge base; never go below the private minimum price.

## Rules of the codebase
- Migrations are additive and numbered. `main` has everything through **118**; 119 = unified leads (campaign names on contacts, `lead_list` and `lead_summary`). 120 = price offer and starting-from prices. 121 = lead refusals (`refusal`, `refused_at` on `nurture_contacts`). 122 = Facebook lead sync (`fetch_error`, `last_synced_at`). 123 = call-back sources widened (`flow_qualified`, `whatsapp_ctwa`). 124 = All messages (`handled_at` on the chat tables; `lead_channel` reports `whatsapp_ctwa` as `whatsapp_ad`). 125 = call list (`follow_up_*` on contacts, `instagram_conversations`, `messenger_conversations`). 126 = after-visit care (`aftercare_*`, `checkin_*`, `review_*`, `recall_*` on `appointment_settings`; `completed_at`, `checkin_sent_at`, `review_sent_at`, `recall_sent_at` on `appointments`). 127 = social studio (`kind`, `format`, `media_paths`, `hashtags`, `fb_caption`, `topic`, `goal`, `scheduled_at` on `social_posts`; a `scheduled` status). The next free number is 128. Check `ls supabase/migrations` before picking a number: another branch may have taken it. Never edit a shipped migration.
- **Every new table needs explicit GRANTs** (`GRANT ... TO authenticated` matching the policies, `GRANT ALL ... TO service_role`). This Supabase project does not auto-grant. Missing grants broke a whole page once.
- Every new account-scoped table must also be added to `redeem_invitation` through a new migration. A test (`src/lib/auth/redeem-invitation-migration.test.ts`) enforces it.
- Do not run the full `071_nurture.sql` again. Its second half overwrites `redeem_invitation` with an old version.
- i18n: `messages/{en,es,pt,ko}.json` must keep identical keys.
- AI pattern: the model proposes JSON, code validates every action (`src/lib/agent/*`). The pause switch is enforced in every autonomous sender (`src/lib/ai-controls/coverage.test.ts` lists them).
- Checks: `npx tsc --noEmit`, `npm run lint` (3 old errors in `src/app/(dashboard)/calls/page.tsx`, not ours), `npx vitest run` (241 files, about 2,700 tests), and the build with dummy env: `NEXT_PUBLIC_SUPABASE_URL=https://example.supabase.co NEXT_PUBLIC_SUPABASE_ANON_KEY=dummy SUPABASE_SERVICE_ROLE_KEY=dummy NEXT_PUBLIC_SITE_URL=https://example.com npm run build`.
- Local DB tests: `pg_ctlcluster 16 main start`, then `su postgres -c "psql ..."`.

## Offer and plans (final)
Plans: Starter 999, Growth 2,499, Pro 4,999 rupees a month. Launch offer, Growth and Pro only: **Start** = 2,500 setup fee, first 2 months free, then monthly or yearly. **Best value** = yearly up front (24,990 or 49,990), setup free, 14 months. A Start customer going annual within 45 days gets the 2,500 credited. No free trial. Admin has "Record launch offer" (`start growth`, `best pro`, `upgrade growth`, and so on). Razorpay checkout uses payment links and the `payment_link.paid` webhook. It has never run against real Razorpay.

## What is built (all on main)
Sub-accounts: Admin console → Add sub-account creates a business under the platform owner's login (no sign-up), optionally copying another business's setup (automations off, flows draft, never keys, contacts or templates); migration 112. Autopilot packs: car detailing, retail, dental clinic.
Active business per sign-in session (migration 118): each browser keeps the business it switched to; `profiles.account_id` is only the login's home account. To find the caller's account, read the `my_membership` view (or `current_account_membership()` in SQL), never `profiles.account_id`. Checked by `supabase/ci/per-session-account.sql`.
Facebook lead ads to contacts; Instagram DMs, comments, story replies, ice-breakers, AI DM agent, AI public comment replies (never in approve-first mode), follow-gate rules; Facebook Page comment replies (off by default, toggle in Facebook Leads settings); WhatsApp inbox and flows; lead qualification questions and score; appointments; first-touch message and nurture follow-ups; funnel analytics; website and Google lead capture; AI call-backs (message, then Plivo call, negotiating between list price and private minimum); price list; plan caps (AI replies, comments, voice minutes); AI control page with a pause-all switch; platform admin; launch offer and Razorpay.

Unified leads page (`/leads`, migration 119): every channel in one list with source, campaign, tags and stage. Ad leads are tagged automatically (`src/lib/leads/auto-tag.ts`, only with tags the account already has). Campaign names are looked up by the nurture cron (`src/lib/leads/campaigns.ts`) with the token pasted in Facebook Leads settings, which needs `ads_read`; never tested against real Meta.

Social posts (`/social`, `src/lib/social`, migration 127): photo and carousel posts in square, portrait, landscape or story size, plus the older before/after posts. The AI writes an Instagram caption, a Facebook caption and hashtags from the photos and the owner's notes. Publish now or schedule; the nurture cron publishes due posts (held while AI is paused, marked missed after 6 hours). Stories and carousels for Instagram and Facebook have never run against real Meta. No video or Reels yet.

After-visit care (`src/lib/appointments/aftercare.ts`, migration 126): when a visit is marked completed, the nurture cron sends an approved-template check-in (`treatment_check_in`), a review request (`review_request`) and a recall (`checkup_recall`). Off by default per business, switch and timings on the Appointments page; 9 am to 8 pm only; never to opted-out people; never while AI is paused. Never run against real Meta.

Call list (`/call-list`, migration 125): who to call now, worked out from chats, forms and lead questions (`src/lib/call-list`), with a red bar on every page while someone is urgent. `nurture_contacts.opted_out` is also set when the owner taps Booked or Not interested on a WhatsApp alert (`contacts.owner_outcome`), so it does not by itself mean the customer opted out. That tap does not create an appointment.

## State of production
- Migrations 088 to 106 applied by `db push`. 071/072 nurture tables, the 107 grants and the 108 constraint were applied by hand in the SQL Editor. **109 (Instagram follow-gate) may still need `db push --remote --yes`.**
- AI is paused nowhere. Facebook comments toggle was `false` for Gloss Garage. Two Instagram connections are active, one in `auto`, one in `approve` mode.

## What is still open
0. **Found on 1 Jan 2027:** production had no migrations 121, 122 and 123, and cron-job.org stopped calling `/api/nurture/cron` on 26 Dec after repeated 30-second timeouts, so no follow-ups, reminders or evening summaries went out. The route now answers at once and works in the background; the cron-job.org job must be switched on again by hand. The daily report needs a Meta token with `ads_read` (Settings > Leads from Meta Ads) and the `owner_daily_report` template approved (Settings > Owner alerts). Ad spend has never been read from the real Meta.
1. My own go-live steps (Claude cannot do these): Railway payment method (credit was nearly gone), Price list services, "Business name the AI uses" = Gloss Garage, four WhatsApp templates approved in Meta (`callback_notice`, `lead_welcome`, `lead_follow_up`, `appointment_reminder`), cron-job.org job calling `GET /api/nurture/cron` every 5 minutes with header `x-cron-secret`.
2. Test the follow-gate on Instagram with a second account. Meta's follow-status field is unverified.
3. Test one real AI call on my own number. Confirm Plivo is approved for outbound calls in India.
4. Razorpay: keys in Railway, `payment_link.paid` event on the webhook, one test payment.
5. Facebook comment replies: Page `feed` subscription, `pages_manage_engagement` on the token, switch the toggle on.
6. Not built: Instagram buttons and multi-step flows, window-aware sequences, reminder email before free months end, a WhatsApp action log, deal moves from rules.
7. Repeated calls to one lead were reported. Two guards were added, but the cause is unconfirmed. Keep Call attempts at 1 while testing.
8. Legal copy: the setup-fee refund wording in Terms and Refund pages was written by Claude. I must review it.

## Things that live outside the repo
The pitch deck (a Claude artifact), the ad creatives, the Meta ads plan and the checklists were made in the old session. Copy them out before it is archived.
