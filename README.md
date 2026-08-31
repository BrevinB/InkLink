# InkLink

A SpellTable-style web app for playing **physical** Disney Lorcana cards remotely. Point an
overhead camera at your playmat, see each other's feeds, and **click any card in any feed to pop
up a high-res image** — no more holding cards up to the cam.

> **Not affiliated with, endorsed, sponsored, or approved by Disney or Ravensburger.** Fan project
> made under Ravensburger's Community Code. Card data and images are free and always will be.

## Status

| Phase | What | State |
|-------|------|-------|
| 0 | Scaffold + card-data + pHash index | ✅ done |
| 1 | Video rooms (LiveKit) | ✅ done |
| 2 | Click-to-identify (OpenCV.js + ORB + pHash + Tesseract.js) | ✅ done |
| 3 | Game aids (lore/turn/ink counters) | ✅ done |
| 4 | Polish & resilience | ✅ done |
| Host | Deploy configs (see `DEPLOY.md`) | ✅ ready |

**New here? Start with [`TESTING.md`](TESTING.md)** — how to run it and test every feature.

See `ProjectPlan.txt` for the full plan, `DEPLOY.md` to ship it, `docs/DECISIONS.md` for
architecture calls, `docs/DATA-NOTES.md` for the legacy-data reality, and `RECOGNITION.md` for the
identify pipeline.

## Develop

```bash
npm install                 # workspace install (npm is canonical — package-lock.json is the lockfile)
npm run build:catalog       # merge legacy per-set JSON -> packages/card-data/src/generated/*
npm run build:hash-index    # precompute pHash for every local card image (needs sharp)
npm run build:orb-index     # precompute visual descriptors for card recognition
npm run smoke               # Phase 0 acceptance check (counts + invariants)
npm test                    # vitest
```

Set `INCLUDE_REMOTE_IMAGES=1` for either recognition-index command to download and cache public
remote images for sets missing from the legacy local image library. The committed indexes were
built this way and cover all 2,908 catalog cards.

### Running the rooms (Phase 1)

```bash
# 1. Start a local LiveKit dev server (well-known devkey/secret — no signup):
#    brew install livekit  (or see https://docs.livekit.io)
livekit-server --dev

# 2. In another terminal, boot the API server + web client:
npm run dev          # server on :3001, web on :5173

# 3. Open http://localhost:5173 in two tabs/devices, create a room in one,
#    paste the URL into the other. Each publishes its overhead camera.
```

For production, point the server at a LiveKit Cloud project (free tier) via `LIVEKIT_URL`,
`LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, and the web at the API via `VITE_SERVER_URL`.

The legacy *Ink Well Keeper* assets (card JSON + ~5.5k AVIF images) live **outside this repo** at
`/Users/brevin/Developer/Inkwell Keeper/Inkwell Keeper/`. The build scripts read from there
(override with `LEGACY_ROOT=...`) and emit committed JSON artifacts, so the app itself is
self-contained — it does not need the legacy assets at runtime (images come from the Lorcast CDN).

## Layout

```
apps/web        React+TS+Vite client            (Phase 1)
apps/server     Fastify + ws + LiveKit tokens    (Phase 1)
packages/shared zod schemas (RoomState, IdentifyResult, messages)
packages/card-data  normalized 2,908-card catalog + image manifest + helpers
packages/phash  DCT-64 perceptual hash + Hamming nearest-neighbor index
tools           build-hash-index.ts
docs            DECISIONS.md, DATA-NOTES.md
```
