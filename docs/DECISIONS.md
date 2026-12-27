# Architecture Decisions — InkLink

Executive decisions made while scaffolding Phase 0. Each records the call, the reasoning, and
what would make us revisit. Decisions that diverge from `ProjectPlan.txt` are marked **[Δ plan]**.

## D1 — Product/repo
InkLink (product name from the plan). Repo dir is `LorcanaTable`. Monorepo root `package.json`
name `inklink`.

## D2 — Package manager: pnpm workspaces (corepack), npm fallback
Best DX for a TS monorepo. Activated via `corepack`. If corepack/network is unavailable, the
workspace globs are also valid npm workspaces — fall back to `npm install`.

## D3 — Recognition: OCR-first **hybrid**, pHash weighted up  **[Δ plan]**
Plan assumed pHash-primary with OCR fallback, and assumed the legacy app used Apple Vision
feature-prints. **Both wrong.** The legacy scanner is OCR-first (collector-line + fuzzy name),
which is the proven path and ports to TS as pure logic. BUT InkLink reads cards off a compressed
overhead video feed where the tiny collector line is often unreadable, so the card **art** (pHash)
must carry real weight. ⇒ Build pHash index now (Phase 0); fuse pHash + OCR in Phase 2 with OCR
as the reprint disambiguator. Full rationale in `RECOGNITION.md`. Revisit if Phase 2 fixtures show
OCR alone clears >90% (then demote pHash to tie-breaker) or pHash alone struggles on reprints.

## D4 — Card-data source of truth: the legacy per-set JSONs  **[Δ plan]**
Plan said "import metadata.json" (single file). Reality: messy per-set files (28 as of 2026-12) + a stale master
to ignore. We merge them into one normalized `catalog.json`. See `docs/DATA-NOTES.md`.

## D5 — Catalog primary key: legacy `id`
e.g. `The_First_Chapter_1_Ariel___On_Human_Legs`. Already the stable join key; `uniqueId`
(`TFC-001`) can be empty for some rows. Dedupe by `id`.

## D6 — Canonical `setCode` from uniqueId prefix, not `sets.json`
`sets.json.setCode` is wrong/legacy for several sets (URS→TUR, ARC→ARI) and `UNK` for others
(EPCOT→DIS-coded but EFA, Winterspell→`11`-coded but WIN, Promo Set 3→P3). The build derives the
joinable code per the set table in `docs/DATA-NOTES.md`.

## D7 — Images: remote Lorcast CDN by default; local AVIF for tooling  **[Δ plan]**
The app's high-res modal uses the card's remote `imageUrl` (Lorcast CDN) — keeps the web deploy
lean (no ~3k-image bundle) and every card (incl. the 5 image-less sets) is covered. The local
AVIF cache (in the Inkwell Keeper dir) is used by the **pHash index tool** and is available as an
optional bundled offline fallback via an `ingest-images` script (later). The image manifest stores
both `remote` (primary) and a resolver for `localSourcePath`. Revisit if Lorcast hotlinking proves
unreliable/ToS-problematic → then bundle+optimize local AVIF into `apps/web/public`.

## D8 — pHash: DCT 64-bit, `sharp` for decode
Standard DCT perceptual hash, 64-bit, hex-encoded, Hamming NN. `sharp` decodes AVIF in Node
(many libs can't). Index hashes the **full card face** (resized square, grayscale) so the runtime
hashes a comparable OpenCV-flattened full-card crop. Cards without a local image are skipped and
counted (backfill from CDN later). Phase 2 may refine to an art-only crop on both sides.

## D9 — Tooling
TypeScript ESM throughout. Vite (web), Wrangler (server), `tsx` (tools + build scripts), Vitest (tests).
The catalog build script uses **only Node built-ins** (no deps) so it runs before any install;
the pHash tool needs `sharp`.

## D10 — Community Code compliance (non-negotiable, from the plan)
Free, no paywall on any card content, persistent "Not affiliated with / endorsed by Disney or
Ravensburger" disclaimer. Enforced as a project rule in `CLAUDE.md`.

## D11 — Hosting: everything on Cloudflare  **[Δ plan]**
Replaced Vercel (web) + an always-on Fly machine (Fastify, rooms in memory) in December 2026. A Fly
restart wiped every game and it could never grow past one machine. Now each room is a Durable Object
that persists every change and sleeps when idle, and the web client ships in the same deploy, so there
is no CORS, no cross-host config, and nothing to keep warm.

Video moved from LiveKit Cloud to Cloudflare's Realtime SFU at the same time: 1,000 GB free a month
against 50, and one account. It has no client SDK, so `apps/web/src/lib/mediaClient.ts` is ours. Player-
to-player video was the alternative; it needs three uploads per person at four players and exposes IPs.
Revisit if maintaining the media client becomes a burden.

## Open questions deferred
- Bundle vs hotlink images (D7) — revisit after Phase 2.
- Max players v1 — lock to 2, design state for 4.
