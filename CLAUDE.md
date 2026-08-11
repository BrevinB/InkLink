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
- `npm test` — Vitest.
- `npm run dev` / `npm run build` — web + server dev, production web build.

## Layout
```
apps/web        React+TS+Vite client (rooms, identify, gameaids, lib)
apps/server     Fastify + ws: rooms, state, LiveKit token minting
packages/shared zod schemas + shared types (RoomState, IdentifyResult, …)
packages/card-data  normalized catalog + image manifest + Card types + build script
packages/phash  DCT pHash + Hamming nearest-neighbor index (shared web+tools)
tools           build-hash-index.ts (one-time precompute)
docs            DECISIONS.md, DATA-NOTES.md
```

## Code style
- TypeScript ESM everywhere; `strict` + `noUncheckedIndexedAccess`. No `any` without a comment.
- Validate external/peer data with zod (`packages/shared`). Server is the authority for room state.
- Match the style of surrounding code. Keep comments at the same density as neighbors.
- Recognition runs **client-side** on the viewer's machine — no per-click server round-trip.

## Workflow
- Work **one phase at a time** (see `ProjectPlan.txt`). Write tests for each phase's acceptance
  criteria before marking it done; run the acceptance test, then commit.
- Legacy assets live OUTSIDE this repo at
  `/Users/brevin/Developer/Inkwell Keeper/Inkwell Keeper/` — read-only source for data/images.

## Data facts that bite (see docs/DATA-NOTES.md for the full table)
- 19 per-set JSON files, NOT one metadata.json. Ignore `Data/.json`, `*.backup*`, `backups/`.
- Canonical `setCode` = uniqueId prefix (URS→TUR, ARC→ARI, EPCOT→EFA, Winterspell→WIN).
- 5 sets have NO local images (EPCOT, Promo Set 3, Challenge Yr 3, Winterspell, Wilds Unknown).
- Images are AVIF (+ jpg dupes); local image dir is the SLUG, filename leading token is the setCode.
