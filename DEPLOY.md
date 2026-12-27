# Deploying InkLink

Two pieces: **Cloudflare** serves everything of ours from one Worker (the static web client, the
API, and one Durable Object per room), and **LiveKit Cloud** carries the video. There are no
machines to keep running; an idle site costs nothing.

> **Live:** https://inklink.pgrjbsgk5t.workers.dev

Keep the app itself free and unpaywalled per the Community Code.

## Deploy
```bash
npx wrangler login      # once per machine
npm run deploy          # typecheck, test, build, upload
```
Deploying mid-game is safe: players reconnect within a few seconds and keep their lore, ink and turn.
To undo a bad deploy: `npm -w @inklink/server exec wrangler rollback`.

## First-time setup: LiveKit keys
Create a project at https://cloud.livekit.io, then an API key under its settings. Run each of these
from `apps/server` and paste the value when asked. They take effect immediately:
```bash
npx wrangler secret put LIVEKIT_URL          # wss://<project>.livekit.cloud
npx wrangler secret put LIVEKIT_API_KEY
npx wrangler secret put LIVEKIT_API_SECRET
```
`/health` returns 503 until all three are set. The Worker also refuses the public
`livekit-server --dev` key and non-`wss://` URLs anywhere but localhost.

## Check it
- `curl https://<site>/health` reports `ok: true`.
- Create a room, open the link on a second device, confirm both see each other, click a card.

## Custom domain
Add the domain to the Cloudflare account, then add
`"routes": [{ "pattern": "play.example.com", "custom_domain": true }]` to
`apps/server/wrangler.jsonc` and deploy. Nothing else refers to the hostname.

## Notes
- Recognition runs in the browser, so clicks cost no server work. Card images come from the Lorcast
  CDN. The first identify downloads ~26 MB, cached afterwards; Cloudflare doesn't bill static assets.
- **Video is the constraint.** LiveKit's free plan has a monthly bandwidth cap; at our 4 Mbps ceiling
  a two-player hour can use up to ~3.6 GB. Check usage in its dashboard.
- The largest file is the ORB index (~18 MB); Cloudflare's per-file limit is 25 MiB.
- Empty rooms are deleted after an hour. A disconnected player keeps their seat for 90 seconds while
  others are still playing.
- Video tokens are only minted for a connected, admitted player (a per-socket ticket), so the public
  endpoint can't bypass the room size or burn LiveKit quota. Rate limits are per IP and approximate.
- Logs: `npm -w @inklink/server exec wrangler tail`.
