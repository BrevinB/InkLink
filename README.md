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
| 1 | Video rooms (LiveKit) | ⬜ next |
| 2 | Click-to-identify (OpenCV.js + pHash + Tesseract.js) | ⬜ |
| 3 | Game aids (lore/turn/ink counters) | ⬜ |
| 4 | Polish & resilience | ⬜ |

See `ProjectPlan.txt` for the full plan, `docs/DECISIONS.md` for architecture calls,
`docs/DATA-NOTES.md` for the legacy-data reality, and `RECOGNITION.md` for the identify pipeline.

## Develop

```bash
npm install                 # workspace install (pnpm also works once corepack is fixed)
npm run build:catalog       # merge legacy per-set JSON -> packages/card-data/src/generated/*
npm run build:hash-index    # precompute pHash for every local card image (needs sharp)
npm run smoke               # Phase 0 acceptance check (counts + invariants)
npm test                    # vitest
```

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
