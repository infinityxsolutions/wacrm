# Railway deployment

Production runs on Railway (service `wacrm`) and builds from the repo's
`Dockerfile`. The repo has no `railway.json`, so the service's settings
live in the Railway dashboard. This page lists what that service needs.
It holds no values. Secrets go in Railway's Variables tab only, never in
the repo or in chat.

Every variable is described in `.env.local.example`.

## Build-time and runtime variables

The Dockerfile declares four build arguments. Railway passes service
variables with the same names into the build. Next.js copies them into
the browser bundle, so **after changing any of them, redeploy** (a restart is not enough):

| Variable | Notes |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Public anon key |
| `NEXT_PUBLIC_SITE_URL` | `https://growthxai.adonaidigitals.com` |
| `NEXT_PUBLIC_APP_LOCALE` | `en` |

Everything else is read at runtime. A change takes effect after Railway restarts the service.

## Runtime variables by feature

| Feature | Variables | If unset |
|---|---|---|
| Core (required) | `SUPABASE_SERVICE_ROLE_KEY`, `ENCRYPTION_KEY`, `META_APP_SECRET` | App or webhooks fail |
| Platform admin | `PLATFORM_ADMIN_EMAILS` | Nobody sees `/admin` |
| Platform AI | `PLATFORM_AI_API_KEY`, `PLATFORM_AI_PROVIDER`, `PLATFORM_AI_MODEL`, `PLATFORM_AI_BASE_URL` | Accounts on platform AI get no AI |
| WhatsApp templates with image header | `META_APP_ID` | Image-header templates fail |
| Instagram | `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `INSTAGRAM_WEBHOOK_VERIFY_TOKEN`, optional `INSTAGRAM_REDIRECT_URI`, `INSTAGRAM_ENABLE_PUBLISH` | Instagram off |
| Facebook Lead Ads and Messenger | `FACEBOOK_LEADS_VERIFY_TOKEN` | Webhook verification fails |
| Razorpay | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Checkout and payment webhook fail |
| Brevo email | `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_WEBHOOK_SECRET` | Email is a no-op |
| Automations and flows cron | `AUTOMATION_CRON_SECRET` | Those cron routes return 503 |
| Nurture and call-backs cron | `NURTURE_CRON_SECRET` | Those cron routes return 503 |

`ENCRYPTION_KEY` must be the same in every environment that shares the
database. Changing it breaks every stored WhatsApp, Plivo and AI key.

Plivo, Bolna and WhatsApp credentials are not environment variables.
Each account enters its own in Settings.

## Cron jobs

Nothing in the repo schedules these. Use cron-job.org (or a Railway cron
service) to call each with `GET` and the header `x-cron-secret`:

| Route | Secret | Needed when |
|---|---|---|
| `/api/nurture/cron` | `NURTURE_CRON_SECRET` | Always. Every 5 minutes. Also runs due AI call-backs |
| `/api/callbacks/cron` | `NURTURE_CRON_SECRET` | Optional; the nurture job already covers call-backs |
| `/api/automations/cron` | `AUTOMATION_CRON_SECRET` | Automations use Wait steps |
| `/api/flows/cron` | `AUTOMATION_CRON_SECRET` | Flows use waits |

## Webhook URLs to register

| Service | URL | Verification |
|---|---|---|
| WhatsApp (Meta) | `/api/whatsapp/webhook` | Per-account verify token, signature with `META_APP_SECRET` |
| Instagram | `/api/webhooks/instagram` | `INSTAGRAM_WEBHOOK_VERIFY_TOKEN` |
| Facebook Lead Ads | `/api/facebook-leads/webhook` | `FACEBOOK_LEADS_VERIFY_TOKEN` |
| Facebook Messenger | `/api/facebook-messenger/webhook` | `FACEBOOK_LEADS_VERIFY_TOKEN` |
| Razorpay | `/api/webhooks/razorpay` | `RAZORPAY_WEBHOOK_SECRET`, event `payment_link.paid` |
| Brevo | `/api/webhooks/brevo?token=<BREVO_WEBHOOK_SECRET>` | Token in the URL |

Plivo callbacks are not signature-checked yet (see `HANDOVER.md` §7).

## After a merge to main

1. Wait for the Railway deployment to show **Active**.
2. `git pull`
3. `npx supabase migration list --linked` (107 and 108 were applied by hand)
4. `npx supabase db push --remote --yes`
