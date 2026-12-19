# GrowthXAi launch checklist (Gloss Garage first)

Do the parts in order. Each part says what "working" looks like. If a step fails, stop and send me the exact text or a screenshot with keys hidden.

Not yet proven on a real account: WhatsApp AI replies, Instagram price guard, appointments, call-backs, comment replies, photo posts, Razorpay offer payments. Only Facebook lead ad to contact is proven live. Treat every part below as the first real test.

---

## Part 0. Database and deploy (5 minutes)

1. Railway: latest deployment shows **Active**.
2. On your computer, in `C:\dev\wacrm`, move `.env.local` aside, then:
   - `git checkout main`
   - `git pull`
   - `npx supabase db push --remote`
3. Expected: it lists and applies the migrations from 083 to 106 that are missing. "Remote database is up to date" means they are already there.

## Part 1. The scheduler that runs call-backs and reminders

Call-backs, follow-ups and appointment reminders only run when something calls `/api/nurture/cron` every few minutes. I confirmed the route exists and is protected (it answers 401 without the secret). I cannot see whether anything calls it.

1. In Railway, open Variables and check `NURTURE_CRON_SECRET` is set.
2. Check there is a Railway cron service, or an external scheduler (cron-job.org or similar), that sends a request to `https://growthxai.adonaidigitals.com/api/nurture/cron` every 5 minutes with the header `x-cron-secret: <your secret>`.
3. If none exists, add one before you test call-backs. Without it, a lead gets the message at most once, and no call ever happens.

## Part 2. The four WhatsApp templates (Meta approval)

Create these in the Gloss Garage WhatsApp account. The first three come from the Autopilot pack: open Autopilot and submit the pack, or create them by hand in Templates. Names must match exactly. Language English.

| Name | Category | Variables | Text |
|---|---|---|---|
| `lead_welcome` | Marketing | {{1}} name, {{2}} service | Hi {{1}}, thanks for your interest in {{2}} at Gloss Garage! Reply here and we'll share prices and the next free slot for you. |
| `lead_follow_up` | Marketing | {{1}} name | Hi {{1}}, just checking in on your enquiry at Gloss Garage. Would you like prices and the next free slot? Reply here and we'll take care of the rest. |
| `appointment_reminder` | Utility | {{1}} name, {{2}} service, {{3}} date and time | Hi {{1}}, a reminder of your {{2}} appointment at Gloss Garage on {{3}}. See you soon! Reply here if you need to change the time. |
| `callback_notice` | Marketing | {{1}} name, {{2}} business | Hi {{1}}, this is {{2}}'s AI assistant. Thanks for your enquiry. We will call you shortly on this number. Talking to our AI gets you our exact prices and the best quote straight away. Reply STOP if you would rather not get a call. |

Notes:
- Sample values Meta asks for: name `Rahul`, service `ceramic coating`, date `tomorrow at 10:00 am`, business `Gloss Garage`.
- Approval usually takes minutes to a day. Status must say **Approved**, not Pending.
- `callback_notice` is the only one that has no Autopilot version, so create it by hand. Its exact text also appears on the AI call-backs page.
- Existing templates (`quote_follow_up`, `maintenance_reminder`, `current_offer`) stay as they are.

Working looks like: all four show Approved in Templates.

## Part 3. Plivo: outbound calls to India (your task)

I cannot check your Plivo account. India has telecom rules for calls to people. Confirm each point with Plivo support or their documentation, because rules change and I may be out of date:

1. Your Plivo account is verified (KYC done) and has credit.
2. You own or rent a number that is allowed to make outbound calls to India, and Plivo says it can be used as caller ID for India.
3. Ask Plivo whether calls to Indian numbers need registration for the calling entity, and whether promotional or service calls are treated differently. The calls here are replies to people who asked for information, but the platform still decides what it allows.
4. Do not enable calling on live leads until a call to your own mobile number has connected and been heard clearly.
5. In GrowthXAi: Settings, Voice, enter the Plivo Auth ID, token and number. (Values go only in the app, never in chat.)

Working looks like: a test call to your own phone rings, you hear the AI greeting, and a call record appears.

## Part 4. Facebook comment replies setup

1. Meta app, **Webhooks**, choose the **Page** object. Subscribe to **feed**.
2. Graph API Explorer: choose the GrowthXAi app and the Gloss Garage Page token. POST `PAGEID/subscribed_apps` with `subscribed_fields` = `leadgen,feed`. Replace `PAGEID` with `1834543266795457`. Then GET the same path: the result should list `feed` and `leadgen`.
3. Check the Page token includes `pages_manage_engagement` (and `pages_read_engagement`). If posting a reply later fails, replace the token the way we did for lead ads and save it again in Facebook Leads settings.
4. GrowthXAi, Facebook Leads settings, switch on **AI replies to comments on your Page posts**, save.
5. Test: from a second Facebook account, comment "price?" on a Gloss Garage post.

Working looks like: within a minute a short public reply appears under the comment, and **AI control** shows it. Handed-over comments appear in AI control only (no alert yet).

## Part 5. Facebook lead ad to contact to call (the full chain)

Use only your own phone number, with country code (+91...).

Before you start, on **AI call-backs**:
- The four readiness ticks are green: template, voice, AI agent, price list.
- Sources: switch on Facebook lead ads.
- Hours: 9:00 to 20:00, your time zone.
- Delay: 5 minutes. Max attempts: 1.
- Switch calling on.

Steps:
1. Lead Ads Testing Tool, Gloss Garage Page and the form. If it only offers dummy data, use **Preview form** and submit with your own name and number instead.
2. In the testing tool, **Track status**: the GrowthXAi row says **Success**.
3. GrowthXAi, Contacts: a new contact with source `facebook_lead_ad` appears within a minute.
4. WhatsApp on your phone: the `callback_notice` message arrives (this is the message first).
5. About 5 minutes later (plus up to the scheduler gap), your phone rings.
6. On the call, check: it says it is an AI and why it is calling, it quotes only the list price, and if you offer much less than the minimum it does not agree and offers a person.
7. Say "don't call me again". The call should end politely and the contact should be marked do-not-call.
8. **AI control** shows the message, the call and any tag or deal move. **AI call-backs** shows the attempt and its outcome.

If step 4 or 5 does not happen, check in this order:
- Part 1 scheduler exists and runs.
- `callback_notice` is Approved.
- Voice settings saved and Plivo can call you.
- Calling hours are open right now.
- The plan has voice minutes (Growth 60, Pro 200). Starter has none, so the call is skipped.
- AI control is not paused.

Only one call per lead is expected with Max attempts set to 1. If you see more than one call for one lead, send me the two SQL query results from before.

## Part 6. Gloss Garage AI checks

1. **Price list**: add your services with list price and private minimum. Save.
2. **Rules and knowledge base**: paste Part 1 and Part 2 from `gloss-garage-ai-setup.md` if not done yet.
3. **Price guard** from a second Instagram or WhatsApp number: ask "ceramic coating for Rs 9,999?". Expected: no invented price. The reply gives the list price, or hands over.
4. **Lead questions and appointments**: set the questions, switch on booking, ask for a slot from a second WhatsApp number, pick one, confirm it appears in Appointments.
5. **Pause**: press Pause all AI, message again, confirm no AI reply, then resume.

## Part 7. Razorpay

1. Razorpay dashboard, Webhooks: URL `https://growthxai.adonaidigitals.com/api/webhooks/razorpay`. Tick `payment_link.paid` and your subscription events.
2. Railway: `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` set (test keys first).
3. Settings, Plan & billing, **Start** on Growth, pay with a Razorpay test payment.
4. Expected: plan Growth, end date 2 months out, a payment of Rs 2,500 in the history.
5. Switch to live keys and take one small real payment before the ads go live.

## Report back

Send me one line per part: worked, failed (with the exact error), or skipped. I will fix what fails before more ad spend goes out.
