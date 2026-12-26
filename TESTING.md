# Testing InkLink

A practical, step-by-step guide to running and testing InkLink — from a 60-second sanity check
to a full two-device card-identify run. Start at the top; each section builds on the last.

> **The single most important gotcha:** browser camera access (`getUserMedia`) only works on
> **`localhost`** or **`https://`**. Plain `http://<your-ip>:5173` from a phone will silently fail
> to get a camera. See [§4 Two-device testing](#4-two-device-testing-the-real-setup) for the fix.

---

## 0. Prerequisites

- **Node ≥ 20** (built/tested on Node 22–26), **npm** (comes with Node).
- For video: **LiveKit**. Local dev needs the LiveKit server binary:
  ```bash
  brew install livekit         # macOS; see https://docs.livekit.io for other OSes
  ```
- A webcam (built-in is fine). Two devices (laptop + phone) make the best test but aren't required.

Install dependencies once:
```bash
cd /Users/brevin/Developer/LorcanaTable
npm install
```
The card catalog and pHash index are already generated and committed, so nothing else to build to
start.

---

## 1. Automated checks (no camera, no LiveKit — ~1 minute)

Run these first. If they're green, the data pipeline, recognition core, and server logic are sound.

```bash
npm run smoke        # catalog + image manifest + hash index invariants
npm test             # 51 unit/integration tests
npm run typecheck    # full TypeScript check across all packages
VITE_SERVER_URL=https://example.invalid npm run build  # production web bundle sanity check
```

**Expected:**
- `npm run smoke` ends with `PASS` and prints `3561 cards · 28 sets`, `3547 local · 14 remote-only`,
  and full 3,561-card pHash + ORB coverage.
- `npm test` → `Test Files 6 passed`, `Tests 51 passed`. This includes the important one:
  *pHash-alone identifies real card images with no OCR* (proves the matching core works end-to-end).
- `npm run typecheck` prints nothing and exits 0.
- The configured build ends with `✓ built in …` and lists chunks (the big `opencv-*.js` is
  expected). An unconfigured production build intentionally fails instead of shipping a localhost
  backend URL.

> What this does **not** test: live video, the in-browser camera→OpenCV→OCR pipeline, and the
> Docker image. Those need a browser/camera and are covered below.

**Headless identify e2e (no camera needed):** with `npm run dev` running, this renders real card
images into a fake video feed in headless Chromium, clicks them, and checks the pipeline returns
the right card (OpenCV worker + localization + pHash + OCR + fusion, end to end):
```bash
node tools/identify-e2e.mjs        # needs the legacy image dir (LEGACY_ROOT) for test images
```

**Real-photo accuracy (needs the private photos in `tools/ml/realdata`):** clicks 257 hand-labelled
cards in real table photos through the production pipeline and reports accuracy and speed.
```bash
MIN_TOP3=0.95 node tools/identify-bench.mjs   # last run: 98.8% top-1, ~1.1s median
```

---

## 2. Fastest real run — one machine, two browser tabs (~5 minutes)

This exercises rooms, video publish/subscribe, layout sync, counters, and the identify UI on
`localhost` (so the camera works).

**Terminal 1 — LiveKit:**
```bash
livekit-server --dev
```
Leave it running. It prints `starting LiveKit server` and listens on `ws://localhost:7880` with the
well-known dev key/secret the app already defaults to.

**Terminal 2 — the app:**
```bash
npm run dev
```
This starts the API server on **:3001** and the web client on **:5173** (you'll see colored
`server` / `web` logs). Wait for `Local: http://localhost:5173/`.

**In the browser:**
1. Open **http://localhost:5173** → click **Create a room**. You land on `/room/<code>`.
2. The first-run **setup tips** modal appears — read it, click *Got it*.
3. The **join form** shows: enter a name, pick your camera, **Join table**. Grant camera access.
4. You should see **your overhead feed** with your name + a turn dot + a green connection dot.
5. **Copy the room link** (header button), open it in a **second tab** (or a second browser /
   incognito window so it gets its own identity), join with a different name.
6. Both tabs now show **two feeds**. (On one machine both tabs grab the same webcam, so you'll see
   the same picture twice — that's expected and proves publish + subscribe both work.)

Now walk the [feature checklist in §5](#5-feature-test-checklist).

> **No LiveKit running?** You can still test the landing page, room creation, the join form, and
> the *graceful* "Couldn't connect to the video server" screen — only the actual video needs
> `livekit-server --dev`.

---

## 3. Testing card identification (the headline feature)

Recognition runs on whatever is in the video feed. Three ways to test it, easiest first:

**A. Without any cards (UI + fallback path):**
Click anywhere on a feed. A modal opens: *"Reading the card…"* → since there's no card, it ends at
*"Couldn't read that card"* with a **manual search** box. Type a card name (e.g. `Elsa`) — you
should get a grid of matching cards; click one to see it in high-res. This validates the pipeline
loads (OpenCV + Tesseract download on first click — the ~10MB OpenCV chunk; give it a few seconds),
the modal lifecycle, and the search fallback.

**B. Point the camera at card images on a screen (no physical cards needed):**
Open a few Lorcana card images full-size on a phone or second monitor (e.g. from the Lorcast site).
Hold/point your webcam at one so it roughly fills the frame, then **click it in the feed**. You
should get the correct card with a confidence %. Try a few different cards.

**C. Real setup (physical cards, overhead cam):**
Mount the camera overhead pointing down at your playmat (a phone on a clip works great). Lay out a
few cards, then click each one in the feed.

**D. Drag-to-select (when a click misses):**
If clicking a card doesn't identify it — common when cards are small, touching, or steeply angled —
**drag a box around the card** in the feed instead. That isolates it for the matcher and scans the
whole catalog; the most likely card appears with **alternates** to confirm. The hover tooltip on a
feed reminds you: *"click a card — or drag a box if it misses."*

**What to look for when identifying:**
- The correct card pops up in high-res within ~1–2s (first identify is slower — the ~10MB OpenCV
  chunk and the ~18MB ORB descriptor blob download once, then cache).
- A **confidence %** and a "matched by image / number / name" note.
- If it's unsure, a **"Did you mean…"** strip of alternates appears — clicking one swaps the result.
- The card is added to the **Recent** rail at the bottom; click a thumbnail to re-open it.

> **The single biggest accuracy factor is how large the card is in the frame.** Recognition matches
> art features (ORB), which works best when a card fills a good share of the feed (camera overhead
> or close). A laptop webcam looking *across* the table makes cards small (~125px) and they become
> hard to identify even with drag-select — position the camera more overhead, or move closer, so
> each card is at least ~250px. Even lighting and reduced foil glare help too. The "Tips" button
> (header) re-opens the setup guide.

---

## 4. Two-device testing (the real setup)

The intended experience is **phone = overhead cam, laptop = the table view** (or two people on
different networks). The blocker: a phone loading `http://<laptop-ip>:5173` gets **no camera**
because it's an insecure origin. Pick one fix:

**Option 1 — Tunnel (quickest for a one-off test).** Expose both the web and the server over https:
```bash
# install a tunnel, e.g. cloudflared or ngrok
ngrok http 5173      # gives https URL for the web
ngrok http 3001      # gives https URL for the server  (or run two tunnels)
```
Then start the web pointed at the server tunnel:
```bash
VITE_SERVER_URL=https://<server-tunnel> npm run dev:web
```
Open the **web https URL** on both devices. (LiveKit dev server is also `ws://` — for a fully
remote test you'll want LiveKit Cloud, see Option 2.)

**Option 2 — Deploy it (most realistic).** Follow `DEPLOY.md`: LiveKit Cloud + the server on
Fly + the web on Vercel. You get real `https`/`wss`, and any two devices on any
network can join by link — which is the actual product. This is the recommended way to test the
"friends across the world" scenario.

**Option 3 — Same machine, two browsers** stays on `localhost` and needs none of the above; it just
can't validate the phone-as-camera ergonomics.

Once camera works on both devices: phone joins as the overhead cam, laptop joins (or just watches),
and you click cards in the **phone's feed from the laptop** — confirming identify works on a
*remote* peer's stream, which is the whole point.

---

## 5. Feature test checklist

Tick these off in the two-tab (or two-device) session:

**Rooms & video**
- [ ] Create room → URL shows `/room/<code>`; copy-link button copies it.
- [ ] Second participant joins by link and both see each other's feeds.
- [ ] Each feed shows the correct **name**, a **turn dot** (gold on the active player), and a
      **connection-quality dot** (green/amber/red).
- [ ] **Layout toggle**: switch **grid ↔ focus** in one tab → it changes in *both* tabs (synced).
- [ ] In **focus** layout, clicking a thumbnail promotes it to the big feed.
- [ ] **Mic** toggle turns audio on/off (test with a friend, or you'll hear an echo on one machine).
- [ ] A **5th** joiner is rejected with a "room is full" message (rooms cap at 4).

**Identify** (see §3)
- [ ] Clicking a feed opens the modal and either identifies or offers manual search.
- [ ] Manual search finds cards by name and shows them in high-res.
- [ ] Alternates strip appears for ambiguous matches; the Recent rail fills up.
- [ ] **Esc** closes the modal; clicking the dark backdrop closes it.

**Game aids (counters)**
- [ ] **Counters** toggle (header) shows/hides the panel (sidebar on desktop, bottom sheet on a
      narrow window).
- [ ] **Lore +/−** in one tab updates in the other; click + fast 5× → it lands on exactly +5
      (no race).
- [ ] **Ink +/−** syncs the same way.
- [ ] Drive a player to **20 lore** → a 🏆 win banner appears for everyone.
- [ ] **End turn →** advances the turn dot to the next player and bumps the turn number; the
      **turn clock** resets.
- [ ] **New game** zeros all counters and the turn (after the confirm prompt).

**Resilience**
- [ ] **Refresh** a tab mid-game → it rejoins the same room with **lore/ink intact** (within ~90s).
- [ ] Briefly drop Wi-Fi / stop & restart `livekit-server` → the feed reconnects without a full
      rejoin.
- [ ] Open on a phone-width window (or DevTools device mode) → layout is usable; counters become a
      bottom sheet.

**Compliance**
- [ ] The **"not affiliated with Disney/Ravensburger"** disclaimer is visible on every screen.

---

## 6. Production-style server check (optional)

Verify the bundled server (what ships in Docker) boots and mints tokens:
```bash
npm -w @inklink/server run build         # esbuild -> apps/server/dist/server.mjs (~131KB)
PORT=3001 LIVEKIT_URL=wss://example.livekit.cloud \
  LIVEKIT_API_KEY=k LIVEKIT_API_SECRET=s CORS_ORIGIN=http://localhost:5173 \
  npm -w @inklink/server run start:prod
# in another terminal:
curl -s localhost:3001/health           # -> {"ok":true,"livekit":"wss://...","devLiveKit":false}
```
Docker image (needs Docker running; built from the repo root):
```bash
docker build -f apps/server/Dockerfile -t inklink-server .
docker run -p 3001:8080 -e LIVEKIT_URL=... -e LIVEKIT_API_KEY=... -e LIVEKIT_API_SECRET=... \
  -e CORS_ORIGIN=... inklink-server
```

---

## 7. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Camera picker is empty / "access denied" | Page isn't a secure context. Use `localhost`, or `https`/a tunnel (see §4). Also check the browser's camera permission for the site. |
| "Couldn't connect to the video server" | `livekit-server --dev` isn't running, or `LIVEKIT_URL` is wrong. Start LiveKit; check the header status text. |
| Feeds connect but you see no video | The other tab hasn't granted camera, or both tabs are fighting over one camera — grant access in each; try different browsers. |
| Mixed-content / `ws` blocked on https | On an `https` page, `LIVEKIT_URL` must be `wss://` (not `ws://`). LiveKit Cloud gives `wss`. |
| CORS error in the console | Server `CORS_ORIGIN` must exactly match the web origin (scheme + host + port). In dev it defaults to allow-all; in prod set it. |
| First card identify hangs a few seconds | Expected — OpenCV (~10MB) and the Tesseract worker load on first use, then cache. |
| Identify is wrong/low-confidence | Improve framing: overhead, even light, card fills the frame, reduce foil glare. Use the alternates / manual search. |
| `livekit-server: command not found` | Install it (`brew install livekit`) or use LiveKit Cloud. |
| Port already in use (3001/5173/7880) | Stop the other process or set `PORT` / Vite `--port`. |

---

## 8. What's already proven vs. what needs your eyes

**Proven by automated tests + local integration (CI-green):** catalog/image mapping, pHash
matching (10/10 top-1 on real cards), the name/number/fusion matchers, server room logic, ws state
sync, room-full reject, reconnect-keeps-state, counter deltas, and prod-mode token minting.

**Needs a human/browser to confirm (couldn't run headlessly):** live multi-person video, the
in-browser camera→OpenCV→Tesseract identify pipeline end-to-end, the responsive layout feel, and
the Docker image build. The two-tab run in §2 + the identify test in §3 cover all of these in ~15
minutes.

If something's off, the browser **DevTools console** (F12) and the `server`/`web` terminal logs are
the first place to look — errors there will name the failing piece.
