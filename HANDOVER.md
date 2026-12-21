# GrowthXAi (WACRM fork): project handover

Last updated: 2026-12-21. Written after moving Claude Code to a new Anthropic account.
Read this with `docs/HANDOFF.md` (on `origin/main`, commit `52b6120`), which holds the
owner's working rules, the plan prices and the production state. No secrets live in
this file or in the repo. Keys stay in `.env.local` (local) and Railway (production).

---

## 1. What this is

GrowthXAi is a multi-tenant WhatsApp, Instagram and Facebook CRM with a controlled AI
agent that captures leads and turns them into sales. One deployment serves many
businesses. Each business is an *account* with its own team, numbers and data.

- Fork of `ArnasDon/wacrm` (MIT). Our repo: `github.com/infinityxsolutions/wacrm`.
- Live: `https://growthxai.adonaidigitals.com` (Railway service `wacrm`).
- Database: Supabase project ref `ypclkxedmlawdggsvhxj` (region Mumbai).
- Main client account: Gloss Garage (car detailing).

## 2. Architecture

```
Browser (React 19, App Router pages; Supabase session in cookies)
   │
Next.js 16.3 on Railway (Dockerfile build; NEXT_PUBLIC_* are baked in at build time)
   ├─ src/app/(dashboard)/*   ~45 CRM pages
   ├─ src/app/(public)/*      pricing, terms, privacy, refund, data deletion, contact
   ├─ src/app/api/*           ~132 route handlers
   │    ├─ webhooks: whatsapp, instagram, facebook-messenger, facebook-leads,
   │    │            razorpay, brevo, plivo
   │    ├─ cron: automations, flows, nurture, callbacks (header x-cron-secret)
   │    └─ v1/*  public REST API (scoped API keys, prefix wacrm_live_)
   ├─ src/lib/*               domain logic, ~50 modules (agent, ai, billing, plivo, ...)
   └─ src/middleware.ts       Supabase session refresh (deprecated name, see §7)
   │
Supabase: Postgres + Auth + Storage + Realtime + pgvector
   supabase/migrations/NNN_*.sql, additive and idempotent, 001 to 110 on origin/main
```

Rules that shape every change:
- **Tenancy:** every business table has `account_id`, RLS through
  `is_account_member(account_id, role)`, and the RESTRICTIVE `account_is_writable`
  policies (SaaS read-only lapse). Webhooks and cron use the service role.
- **Grants:** this Supabase project does not auto-grant. Each new table needs
  `GRANT ... TO authenticated` and `GRANT ALL ... TO service_role` (see 061, 107).
- **Invitations:** each new account-scoped table must be added to `redeem_invitation`
  in a new migration copied from the *latest* definition (104 today). Enforced by
  `src/lib/auth/redeem-invitation-migration.test.ts`.
- **AI pattern:** the model proposes JSON, code validates every action (`src/lib/agent/*`).
  Every autonomous sender must check `isAiPaused`, enforced by
  `src/lib/ai-controls/coverage.test.ts`.
- **Plan caps:** `src/lib/billing/entitlements.ts` and `caps.ts` (AI replies, comment
  replies, voice minutes, call length).
- **i18n:** `messages/{en,es,ko,pt}.json` must keep identical keys (tested).
- **Secrets at rest:** WhatsApp, Plivo and AI keys are encrypted with `ENCRYPTION_KEY`
  (AES-256-GCM). Every environment sharing the database must use the same key.

## 3. Technology stack

Next.js 16.3.8 (Turbopack), React 19.2, TypeScript 6, Tailwind 4, shadcn plus Base UI,
Recharts/Tremor, XYFlow plus dagre, dnd-kit, next-intl, Supabase JS/SSR, Vitest 5,
ESLint 9. Integrations: Meta WhatsApp Cloud API, Instagram Graph, Messenger, Lead Ads,
OpenAI or Anthropic (per-account key or platform key `PLATFORM_AI_*`), Razorpay
(payment links), Brevo (email), Plivo (PSTN voice), Bolna (AI voice agent).
Node 22.12 or later. `mcp-server/` exposes the CRM over MCP.

## 4. Development history

| Period | Work |
|---|---|
| Apr–Jul 2026 | Upstream WACRM 0.1 to 0.8.1: inbox, contacts, pipelines, broadcasts, automations, flows, AI assistant, teams, public API, MCP |
| 21–25 Nov | Fork set up, Supabase plus Railway deploy, table grants (061), renamed to GrowthXAi, `growthxai-crm-builder` skill |
| 26–30 Nov | SaaS layer: plans, limits, read-only lapse, super-admin console, platform AI; Autopilot packs; Brevo email; Razorpay; public pages |
| 1–5 Dec | Instagram phases 1, 2a and 2b (DMs, comments, ice-breakers, lead capture, goal-driven agent, approve-first mode); knowledge-gap loop; nurture follow-ups; WhatsApp call log |
| 6–9 Dec | Plivo PSTN voice with AI answering; Facebook Lead Ads; Messenger; account switcher; calls workspace, overlay, recordings and retention; dashboard redesign |
| 10–17 Dec | Bolna voice step; Plivo fixes; price list and private minimum; lead qualification; appointments; first-touch message; funnel analytics; website and Google lead capture; AI call-backs; one AI pause switch and activity log; plan voice minutes; Facebook comment replies; launch offer and Razorpay checkout; bulk re-engage of stuck leads |
| 18–19 Dec | Comment hand-off alert; Instagram AI public replies and follow-gate; Flows "Trigger AI call-back" node; Meta Ads leads view; `docs/HANDOFF.md` and go-live material |
| 21 Dec | Claude Code moved to a new Anthropic account (§9); this handover |

Branch workflow: one feature per branch (`claude/*`, `feature/*`, `fix/*`), merged to
`main` only after the owner says "merge it". Most December work came from Claude cloud
sessions under the **old** Anthropic account. Those transcripts stayed with that
account. This file and `docs/HANDOFF.md` replace them.

## 5. Completed features (on main)

- **Core CRM:** shared WhatsApp inbox, contacts (tags, custom fields, CSV import),
  pipelines, broadcasts with templates, automations, Flows (beta), dashboard,
  notifications, quick replies, team roles, account switcher, public API, webhooks.
- **AI:** AI Agents (drafts, auto-reply, knowledge base with pgvector, playground, usage),
  knowledge-gap questions, Autopilot industry packs, lead qualification and score, price
  list with a private minimum the AI never goes below, AI control page (pause-all switch
  and activity log).
- **Channels:** Instagram (DMs, comments, story replies, ice-breakers, AI DM agent, AI
  public comment replies, follow-gate rules), Facebook Messenger, Facebook Page comment
  replies (off by default), social photo posts, Brevo email campaigns.
- **Leads:** Meta Lead Ads, website and Google Ads lead forms, instant first message,
  nurture follow-ups, bulk re-engage of stuck leads, funnel report by channel and campaign.
- **Voice and booking:** Plivo PSTN calls with an AI that discloses it is an AI, AI
  call-backs (message first, then call; do-not-call on STOP), Bolna automation step,
  call recordings and retention, appointments with AI booking and reminders.
- **SaaS:** plans (Starter, Growth, Pro), plan caps, launch offer, Razorpay payment
  links, platform admin (record launch offer, mark paid offline, delete account), legal pages.

## 6. Pending work

**Unmerged code**
1. **Call controls** (`fix/call-controls-and-script`): end call, dialer pad, pause and
   resume recording, call script, and manual calls that ring the agent's own phone
   first. Passes every check on main. Rename migration `107_agent_bridge_phone.sql` to
   **`111_`** and add tests before merging. After the merge, every agent must add a
   phone number in Profile.
2. **WhatsApp Business Calling plus browser softphone** (`feature/whatsapp-voice-plivo`):
   rebuild on a new branch after item 1, with migrations **112–116**. Before merging,
   fix: the `greetingForCall` signature (compile error), the missing `isAiPaused`,
   `voiceAllowed` and `callTooLong` checks, plan-minute counting that ignores
   `plivo_whatsapp`, a `redeem_invitation` migration based on 104, the softphone not
   mounted anywhere, and no tests.
3. **Never merge `review/channels-and-misc`.** It uses migrations 102–105 again, and
   its 105 drops the `facebook_comments` check.
4. Small branches still open: `claude/conversations-hero`,
   `feature/unify-messaging-and-leads-tabs`, `ui/sidebar-regroup-leads-messaging`.

**Not built** (from `docs/HANDOFF.md`): Instagram buttons and multi-step flows,
window-aware sequences, a reminder email before the free months end, a WhatsApp action
log, deal moves from rules, Meta Embedded Signup (customers connecting their own
numbers), Brevo for sign-up and reset emails.

**Owner go-live steps** (outside the code): Railway payment method; price list and
"business name the AI uses"; four WhatsApp templates approved (`callback_notice`,
`lead_welcome`, `lead_follow_up`, `appointment_reminder`); an external cron hitting
`/api/nurture/cron` every 5 minutes (plus automations, flows and callbacks cron if
used); Razorpay keys, webhook and one test payment; Facebook comment permissions;
one real AI call test on the owner's own number; legal wording review.

## 7. Known issues

| Issue | Where | Note |
|---|---|---|
| CI is red on lint: 3 `set-state-in-effect` errors | `src/app/(dashboard)/calls/page.tsx:82,102,109` | Present before the fork's recent work; fix in its own PR |
| `middleware.ts` uses a convention deprecated in Next 16 | `src/middleware.ts` | Rename to `proxy.ts` (`node_modules/next/dist/docs/.../proxy.md`) |
| Plivo callbacks are not signature-checked | `src/app/api/plivo/webhook`, `bridge` | Faked requests could create call rows or start AI turns |
| `.env.local.example` lists 7 of about 25 variables | repo root | Missing: Razorpay, Brevo, cron secrets, Instagram, `META_APP_ID`, `FACEBOOK_LEADS_VERIFY_TOKEN`, `PLATFORM_AI_*`, `PLATFORM_ADMIN_EMAILS` |
| Nothing in the repo schedules the 4 cron endpoints | — | Needs cron-job.org or a Railway cron |
| Repeated calls to one lead were reported | callbacks | Two guards were added; cause unconfirmed. Keep call attempts at 1 while testing |
| Flaky test seen once | full `vitest` run | Did not reproduce in 2 re-runs. `instagram/analytics.test.ts` logs uncaught "boom" errors |
| A stale `.next/dev/types` breaks local `tsc` | `.next/` | Delete `.next` or run `next dev` once; source types are clean |
| README, `docs/` and CHANGELOG still describe upstream | — | CHANGELOG stops at 0.8.1, `package.json` says 0.8.0 |
| `docs/HANDOFF.md` says the next migration is 110 | — | 110 has shipped. **Next free number is 111** |
| Nurture migration 071 | — | Never re-run it whole: its second half overwrites `redeem_invitation` |

## 8. Next priorities

1. Fix the 3 lint errors so CI goes green.
2. Merge call controls as migration 111, with tests.
3. Owner go-live steps in §6 (templates, cron, Razorpay test, one real AI call).
4. Rebuild WhatsApp calling as migrations 112–116 with the fixes listed in §6.
5. Plivo signature check; rename `middleware.ts` to `proxy.ts`; complete `.env.local.example`.
6. Meta Embedded Signup, then the remaining "not built" items.

Checks before every merge: `npx tsc --noEmit`, `npm run lint`, `npx vitest run`
(242 files, about 2,700 tests), and a build with dummy env as in `docs/HANDOFF.md`.
After a merge: wait for Railway **Active**, `git pull`,
`npx supabase migration list --linked` (107 and 108 were applied by hand), then
`npx supabase db push --remote --yes`.

## 9. Claude Code account migration (2026-12-21)

- The new Anthropic Pro account is signed in. Its credential files were not touched.
- Restored into `C:\Users\hi\.claude`: `settings.json`, `rules\artemis.md`, 6 old
  project folders (7 sessions, session IDs and hashes verified), and 3 `history.jsonl`
  lines appended.
- Nothing else needed restoring. There are no custom commands, agents, hooks or
  installed plugins. The MCP server `artemis` was already set up. The project skill is
  in git. There was no auto-memory in the backup.
- Not restored on purpose: the old Desktop sign-in tokens, the session `.key` file,
  usage history and account-ID folders.
- `C:\Users\hi\Claude-Migration-Backup` is kept until the owner signs off. It contains
  the old Desktop tokens and a copy of `.env.local`, so keep it private.
- Claude.ai connectors (Google Drive, Canva, Hostinger, Claude Docs) belong to the
  account and must be reconnected on the new one if used.
- Old cloud-session artifacts (pitch deck and others) live in the old claude.ai account.
  Copy them out before it is closed.
