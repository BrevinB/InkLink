# Deploying InkLink

Everything runs on **Cloudflare**: one Worker serves the static web client, the API, and one Durable
Object per room, and the **Realtime SFU** forwards video between players. There are no machines to
keep running; an idle site costs nothing.

> **Live:** https://inklink.pgrjbsgk5t.workers.dev

Keep the app itself free and unpaywalled per the Community Code.

## Deploy
```bash
npx wrangler login      # once per machine
npm run deploy          # typecheck, test, build, upload
```
Deploying mid-game is safe: players reconnect within a few seconds and keep their lore, ink and turn.
To undo a bad deploy: `npm -w @inklink/server exec wrangler rollback`.

## First-time setup: video keys
In the Cloudflare dashboard, open **Realtime > Serverless SFU** and create an app. Then run each of
these from `apps/server` and paste the value when asked. They take effect immediately:
```bash
npx wrangler secret put SFU_APP_ID
npx wrangler secret put SFU_APP_SECRET
```
`/health` returns 503 until both are set.

## Check it
- `curl https://<site>/health` reports `ok: true`.
- `BASE_URL=https://<site> node tools/video-e2e.mjs` plays through a room in real browsers.
- Create a room, open the link on a second device, confirm both see each other, click a card.

## Custom domain
Add the domain to the Cloudflare account, then add
`"routes": [{ "pattern": "play.example.com", "custom_domain": true }]` to
`apps/server/wrangler.jsonc` and deploy. Nothing else refers to the hostname.

## Notes
- Recognition runs in the browser, so clicks cost no server work. Card images come from the Lorcast
  CDN. The first identify downloads ~26 MB, cached afterwards; Cloudflare doesn't bill static assets.
- **Video is what costs money.** Cloudflare includes 1,000 GB a month, then bills $0.05/GB. At our
  4 Mbps ceiling a two-player hour is up to ~3.6 GB (~280 hours free) and a four-player hour ~21 GB.
  Set a billing notification in the dashboard.
- There is no TURN relay, so a network that blocks UDP (some offices and schools) can't do video. Fix:
  create a TURN key, mint short-lived credentials in the Worker, add them to `RTC_CONFIG`.
- The largest file is the ORB index (~18 MB); Cloudflare's per-file limit is 25 MiB.
- Empty rooms are deleted after an hour. A disconnected player keeps their seat for 90 seconds while
  others are still playing.
- Video requests need a connected, admitted player's per-socket ticket and can only reach feeds in
  their own room, so the public endpoint can't burn quota. Rate limits are per IP and approximate.
- Logs: `npm -w @inklink/server exec wrangler tail`.
