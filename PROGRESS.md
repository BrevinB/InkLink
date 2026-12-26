# Build Progress

## Current state (2026-12-26)

Phases 0-4 are done and deployed (see `DEPLOY.md` for URLs). The catalog has 3,561 cards in 28 sets,
through Hyperia City. Click-to-identify scores 98.4% top-1 on real photos at ~1.1s (`RECOGNITION.md`).

Open: a full game between two networks, more test photos from other cameras/tables, CI, room state
that survives a server restart, face-cam PiP, Phase 5 stretch features.

## Original build log (June 2026, historical)

| Phase | What | State | Commit |
|-------|------|-------|--------|
| 0 | Scaffold + card-data catalog + pHash index | ✅ done | fbd9558 |
| 1 | Video rooms (LiveKit) + synced room state | ✅ done | 2bdd153 |
| 2 | Click-to-identify (OpenCV.js + pHash + Tesseract OCR) | ✅ done | (pending) |
| 3 | Game aids (lore/turn/ink counters, synced) | ✅ done | (pending) |
| 4 | Polish & resilience (reconnection, quality, a11y, mobile, setup guide) | ✅ done | ff15db2 |
| Host | Deploy configs (Docker, fly.toml, vercel/netlify, env docs) | ✅ ready | 1741aea |
| 5 | Optional stretch (spectator, deck import, zoom region) | ⬜ (if budget) | — |

Face-cam PiP (Phase 4 optional) deferred — not core to the play loop.

## Where it stands (handoff)

InkLink is **functionally complete through hosting**. Phases 0–4 + deploy configs are built,
tested, and committed. Every commit kept `npm run typecheck`, `npm test` (37 tests), and the web +
server builds green. **Three rounds of adversarial multi-agent review** (Phase 1, Phase 2, and a
final holistic pass) ran; all confirmed findings are fixed, working tree clean.

What works (verified by tests + live local integration here):
- Catalog + pHash index (2,908 cards; pHash hits 10/10 top-1 on real cards).
- Rooms: create/join by link, LiveKit tokens, ws state sync, room-full reject, reconnect-keeps-state.
- Game aids: synced lore/ink/turn counters (delta-based, no rapid-click race), reset.
- Recognition core: number/name/pHash matchers + fusion (unit-tested incl. pHash-alone).

What I could **not** execute in this environment (needs a browser + cameras + LiveKit + Docker):
- Live two-browser video, the in-browser identify pipeline (OpenCV/Tesseract/canvas), the Docker
  image build. These typecheck against real SDK types, the server bundle boots, and three rounds of
  adversarial review covered the code — but they want a real manual run.

### Run it locally tomorrow
```bash
livekit-server --dev            # terminal 1 (brew install livekit)
npm run dev                     # terminal 2 (server :3001 + web :5173)
# open http://localhost:5173 in two tabs, create a room, paste the URL in the other
```
Deploy: see `DEPLOY.md` (LiveKit Cloud + Fly + Vercel/Netlify; needs your accounts).

### Not done (optional)
- Phase 5 stretch: spectator mode, deck import, drag-box multi-identify, board snapshot.
- Face-cam PiP (Phase 4 optional).

## Resume notes
- Legacy assets (read-only): `/Users/brevin/Developer/Inkwell Keeper/Inkwell Keeper/`
- `npm run typecheck` / `npm test` / `npm run build` must stay green before each commit.
- Recognition design: `RECOGNITION.md`. Decisions: `docs/DECISIONS.md`. Data: `docs/DATA-NOTES.md`.
- Hosting boundary: configs + docs are prepared, but the actual deploy (Vercel/Fly/LiveKit Cloud)
  needs the owner's accounts/credentials — left as a documented one-command step.
