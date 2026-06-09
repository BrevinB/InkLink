# Build Progress

Live tracker for the autonomous build. Each phase commits independently so progress is durable.

| Phase | What | State | Commit |
|-------|------|-------|--------|
| 0 | Scaffold + card-data catalog + pHash index | ✅ done | fbd9558 |
| 1 | Video rooms (LiveKit) + synced room state | ✅ done | 2bdd153 |
| 2 | Click-to-identify (OpenCV.js + pHash + Tesseract OCR) | ✅ done | (pending) |
| 3 | Game aids (lore/turn/ink counters, synced) | ✅ done | (pending) |
| 4 | Polish & resilience (PiP, reconnection, quality, a11y, mobile) | 🛠️ in progress | — |
| Host | Deploy configs (Docker, fly.toml, vercel/netlify, env docs) | ⬜ | — |
| 5 | Optional stretch (spectator, deck import, zoom region) | ⬜ (if budget) | — |

## Resume notes
- Legacy assets (read-only): `/Users/brevin/Developer/Inkwell Keeper/Inkwell Keeper/`
- `npm run typecheck` / `npm test` / `npm run build` must stay green before each commit.
- Recognition design: `RECOGNITION.md`. Decisions: `docs/DECISIONS.md`. Data: `docs/DATA-NOTES.md`.
- Hosting boundary: configs + docs are prepared, but the actual deploy (Vercel/Fly/LiveKit Cloud)
  needs the owner's accounts/credentials — left as a documented one-command step.
