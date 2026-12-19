# Growth and go-live material

Working documents from building and launching GrowthXAi. None of it is used by the app at runtime.

- `go-live-checklist.md`: the five steps only the owner can do (Railway card, price list, business name, four WhatsApp templates, cron job).
- `launch-checklist.md`: the seven-part end-to-end test checklist.
- `meta-ads-launch-plan.md` and `meta-ads-pack.md`: Meta ads plan, copy and creative briefs. The offer ad in the pack is marked superseded by the launch plan.
- `creatives/`: the HTML sources for the six ad creatives (4:5 and 9:16). `shot.js` renders them to PNG with Playwright. The PNGs are not stored here.
- `sql/fix-071-nurture.sql`: the hand-applied fix for the nurture tables that migration 071 never created on production. Do not re-run the full `071_nurture.sql`.

The handoff for a new Claude session is `../HANDOFF.md`.
