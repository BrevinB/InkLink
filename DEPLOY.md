# Deploying InkLink

Three pieces: **LiveKit** (media SFU) · **server** (rooms/state/token, Fastify) · **web**
(static React SPA). The web and server are deployed separately; both point at LiveKit.

> Free-tier friendly: LiveKit Cloud + Fly.io/Railway + Vercel/Netlify all have free plans that
> comfortably host a few play-pods. Keep it free and unpaywalled per the Community Code.

## 1. LiveKit (media)

Easiest: **LiveKit Cloud** (free tier).
1. Create a project at https://cloud.livekit.io.
2. Copy the **WebSocket URL** (`wss://<project>.livekit.cloud`) and an **API key + secret**.

(Self-hosting an SFU instead is supported — any LiveKit server URL/key/secret works. For a local
all-in-one trial use `docker compose up --build`, which runs `livekit-server --dev` + the server.)

## 2. Server (Fastify rooms/state/token)

The server mints LiveKit tokens and syncs room state over WebSocket. It's bundled into a lean
Docker image (`apps/server/Dockerfile`, built from the repo root).

Required env / secrets:
| var | value |
|-----|-------|
| `LIVEKIT_URL` | your `wss://…livekit.cloud` (handed to the browser — must be wss in prod) |
| `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` | from LiveKit |
| `CORS_ORIGIN` | your web URL, e.g. `https://inklink.vercel.app` |
| `PORT` | injected by the host (8080 in the image) |

**Fly.io** (config: `fly.toml`, deploy from repo root):
```bash
fly launch --no-deploy           # or `fly apps create inklink-server`
fly secrets set LIVEKIT_URL=wss://<you>.livekit.cloud \
  LIVEKIT_API_KEY=... LIVEKIT_API_SECRET=... CORS_ORIGIN=https://<your-web-domain>
fly deploy
```

**Railway / Render / any Docker host**: point it at `apps/server/Dockerfile` with build context =
repo root, set the env vars above. Note the public server URL (e.g. `https://inklink-server.fly.dev`).

Local prod-style check (copies `apps/server/.env.example` → `.env`; `start:prod` loads it):
```bash
npm -w @inklink/server run build && npm -w @inklink/server run start:prod
```

> The server refuses to start with `NODE_ENV=production` + the public LiveKit dev keys, and warns
> if `CORS_ORIGIN` is unset (that would let any site mint tokens against your LiveKit quota).

## 3. Web (static SPA)

Build outputs `apps/web/dist`. Set **`VITE_SERVER_URL`** (build-time) to the server URL from step 2.

**Vercel** (config: `vercel.json`): import the repo, set env `VITE_SERVER_URL=https://<server>`,
deploy. The included `rewrites` make `/room/:id` work on refresh.

**Netlify** (config: `netlify.toml`): new site from repo, set env `VITE_SERVER_URL`, deploy.

Either way the build command is `npm run build` and the publish dir is `apps/web/dist`.

## 4. Wire-up checklist
- [ ] `CORS_ORIGIN` on the server == the deployed web origin (exact, incl. https).
- [ ] `VITE_SERVER_URL` on the web == the deployed server origin.
- [ ] `LIVEKIT_URL` is `wss://` (browsers block `ws://` from an https page).
- [ ] Open the web URL, create a room, share the link, confirm two devices see each other +
      click-to-identify works.

## Notes
- Recognition (OpenCV.js + Tesseract + pHash) runs entirely in the browser — no server cost per
  click; the server only does rooms/state/tokens, so it stays tiny and cheap.
- Card images are hotlinked from the Lorcast CDN (`remoteImageUrl`); nothing to host.
- First load of a room pulls the catalog (~0.7 MB gz). The first identify lazily pulls the
  recognition stack — OpenCV (~3.4 MB gz), ORB descriptors (~11 MB, incompressible), and the ML
  localizer (~4.3 MB) — roughly 19 MB total, cached by the browser thereafter.
- Room state (names/lore/turn) is **in-memory only**: a server redeploy or scale-to-zero stop
  drops in-progress rooms and players re-create them. Machines with open websockets aren't
  auto-stopped, so this bites on deploys, not mid-game idle.
