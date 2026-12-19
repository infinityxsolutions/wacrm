# Go-live checklist: five things only you can do

Do them in this order. Each step ends with how to check it worked. Send me a screenshot after any step, with keys and passwords hidden.

---

## 1. Railway payment method (5 minutes, do this first)

Your Railway credit was "8 days or $4.10 left". When it runs out the whole app goes offline.

1. Open railway.com, click your account name (top right), then **Billing**.
2. Choose a plan (Hobby is enough to start) and add a card.
3. **Check:** the top-right credit message disappears or shows a plan name.

---

## 2. Price list (15 minutes)

1. In GrowthXAi, switch to the **Gloss Garage** account (top-left switcher).
2. Open **Price list** in the sidebar.
3. Add one row per service. For each row:
   - **Service name**: the words customers use, for example `Ceramic coating`.
   - **List price**: what the AI quotes first.
   - **Minimum price**: the lowest you would ever accept. Only account admins can see it. The AI never sees it and never quotes below it.
4. Start with your 5 to 8 most-asked services. You can add more later.
5. **Check:** the rows show in the list. Open **AI call-backs** and the Price list tick turns green.

If you are unsure about a price, leave that service out. A missing service makes the AI hand over to you. A wrong price makes it promise something you won't honour.

---

## 3. Business name the AI uses (1 minute)

1. Still in the **Gloss Garage** account, open **AI call-backs**.
2. Find **Business name the AI uses** and type `Gloss Garage`.
3. Set **Call attempts** to `1` for now.
4. Click **Save settings**.
5. Leave **Calling** switched **off** until step 4 below is approved.

---

## 4. The four WhatsApp templates (30 minutes, then wait for Meta)

Create each one in **Meta Business Suite, WhatsApp Manager, Message templates, Create template** (or in the app's **Templates** page if it lets you submit to Meta). Use the exact names. Language is **English** for all four.

| # | Name | Category | Variables |
|---|---|---|---|
| 1 | `callback_notice` | Marketing | {{1}} name, {{2}} business |
| 2 | `lead_welcome` | Marketing | {{1}} name, {{2}} service |
| 3 | `lead_follow_up` | Marketing | {{1}} name |
| 4 | `appointment_reminder` | Utility | {{1}} name, {{2}} service, {{3}} date and time |

**1. callback_notice** body:

```
Hi {{1}}, this is {{2}}'s AI assistant. Thanks for your enquiry. We will call you shortly on this number. Talking to our AI gets you our exact prices and the best quote straight away. Reply STOP if you would rather not get a call.
```
Sample values: `Rahul`, `Gloss Garage`

**2. lead_welcome** body:

```
Hi {{1}}, thanks for your interest in {{2}} at Gloss Garage! Reply here and we'll share prices and the next free slot for you.
```
Sample values: `Rahul`, `Ceramic coating`

**3. lead_follow_up** body:

```
Hi {{1}}, just checking in on your enquiry at Gloss Garage. Would you like prices and the next free slot? Reply here and we'll take care of the rest.
```
Sample value: `Rahul`

**4. appointment_reminder** body:

```
Hi {{1}}, a reminder of your {{2}} appointment at Gloss Garage on {{3}}. See you soon! Reply here if you need to change the time.
```
Sample values: `Rahul`, `Ceramic coating`, `tomorrow at 10:00 am`

Notes:
- Meta usually answers in minutes to a day. A rejected template shows a reason: send it to me.
- Do not add links or phone numbers to these texts. That often causes rejection.
- If your Gloss Garage Autopilot already created `lead_welcome`, `lead_follow_up` and `appointment_reminder`, check their status in Templates before creating duplicates.
- **Check:** all four show **Approved**. Then in **Lead questions** set the first-message template name to `lead_welcome`, and on **AI call-backs** make sure the template name is `callback_notice`.

---

## 5. Scheduler for the cron job (10 minutes)

Without this, follow-ups, call-backs and appointment reminders never run.

**5a. Confirm the secret exists**
1. Railway, your project, the `wacrm` service, **Variables**.
2. Look for `NURTURE_CRON_SECRET`. If it is missing, click **New variable**, name it `NURTURE_CRON_SECRET`, and paste a long random value (at least 32 characters). The service redeploys.
3. Copy the value for step 5b. Do not send it to me.

**5b. Create the job on cron-job.org (free)**
1. Sign up at cron-job.org and click **Create cronjob**.
2. **Title:** `GrowthXAi cron`
3. **URL:** `https://growthxai.adonaidigitals.com/api/nurture/cron`
4. **Schedule:** every 5 minutes.
5. Open **Advanced**:
   - **Request method:** `GET` (the route only answers GET)
   - **Headers:** add one header named `x-cron-secret` with the value of `NURTURE_CRON_SECRET`.
6. Save, then click **Test run**.
7. **Check:** open the job's history. A 200 status means it works. A 401 means the header name or value is wrong. Send me the status.

---

## After all five

1. Switch **Calling** on in **AI call-backs**, for your own number first.
2. Submit a Facebook test lead or the website form with **your own number**, with country code.
3. Expect, in order: the WhatsApp notice, then a call after the delay, with the AI saying it is an AI.
4. Try offering a very low price on the call. The AI should hold at or above your minimum and hand over below it.
5. Switch Calling off again until you are happy.
