# CLAUDE.md — InkLink conventions

InkLink is a SpellTable-style web app for playing **physical** Disney Lorcana remotely: players
point an overhead camera at their playmat, see each other's feeds, and **click any card in any
feed to pop up a high-res image**. Read `ProjectPlan.txt` for the full vision, `docs/DECISIONS.md`
for architecture calls, `docs/DATA-NOTES.md` for the legacy data reality, and `RECOGNITION.md`
for the identify pipeline.

## Hard rules (non-negotiable — Ravensburger Community Code)
- **Never gate card content behind a paywall.** Card data and images are free, always.
- Keep the persistent **"Not affiliated with / endorsed by Disney or Ravensburger"** disclaimer.
- No content-locking, no ads over card content. Donations/hosting-support only, if ever.

## Commands (npm is canonical — `package-lock.json` is the only lockfile)
- `npm run build:catalog` — merge legacy per-set JSONs → `packages/card-data/src/generated/*`.
  Pure Node, no deps; safe to run anytime.
- `npm run build:hash-index` — precompute pHash for every local card image → `packages/phash`.
  Needs `sharp`. Run once; commit the output.
- `npm run smoke` — load catalog + hash index, print counts (Phase 0 acceptance check).
- `npm run build:orb-index` — precompute ORB features (the primary matcher) → `packages/phash`.
- `node tools/identify-bench.mjs` — accuracy on 257 real table cards (needs `npm run dev` and the
  private photos in `tools/ml/realdata`). Run it before and after any recognition change.
- `npm test` — Vitest.
- `node tools/video-e2e.mjs` — real browsers in one room (needs `npm run dev`). Run it after any
  change to `mediaClient.ts`, `media.ts` or `room.ts`.
- `npm run dev` / `npm run build` — Vite + `wrangler dev` + a local video stand-in, production web build.
- `npm run deploy` — typecheck, test, build, and ship everything to Cloudflare (`DEPLOY.md`).

## Layout
```
apps/web        React+TS+Vite client (rooms, identify, gameaids, lib)
apps/server     Cloudflare Worker + one Durable Object per room: state + video signalling
packages/shared zod schemas + shared types (RoomState, IdentifyResult, …)
packages/card-data  normalized catalog + image manifest + Card types + build script
packages/phash  DCT pHash + Hamming nearest-neighbor index (shared web+tools)
tools           build-hash-index.ts (one-time precompute)
docs            DECISIONS.md, DATA-NOTES.md
```

## Code style
- TypeScript ESM everywhere; `strict` + `noUncheckedIndexedAccess`. No `any` without a comment.
- Validate external/peer data with zod (`packages/shared`). Server is the authority for room state.
- Rooms hibernate: anything a later message needs goes in Durable Object storage or the socket's
  attachment, never only in a class field.
- Match the style of surrounding code. Keep comments at the same density as neighbors.
- Recognition runs **client-side** on the viewer's machine — no per-click server round-trip.

## Workflow
- Work **one phase at a time** (see `ProjectPlan.txt`). Write tests for each phase's acceptance
  criteria before marking it done; run the acceptance test, then commit.
- Legacy assets live OUTSIDE this repo at
  `/Users/brevin/Developer/Inkwell Keeper/Inkwell Keeper/` — read-only source for data/images.

## Data facts that bite (see docs/DATA-NOTES.md for the full table)
- 28 per-set JSON files, NOT one metadata.json. The catalog build fails if a set with cards isn't
  in its `SETS` table; after adding one, rebuild BOTH indexes with `INCLUDE_REMOTE_IMAGES=1`. Ignore `Data/.json`, `*.backup*`, `backups/`.
- Canonical `setCode` = uniqueId prefix (URS→TUR, ARC→ARI, EPCOT→EFA, Winterspell→WIN).
- 14 odd-numbered variants have no local image; every set otherwise has local art.
- Location scans are stored PORTRAIT (sideways). Orient by the image's shape, never the card type.
- Images are AVIF (+ jpg dupes); local image dir is the SLUG, filename leading token is the setCode.
