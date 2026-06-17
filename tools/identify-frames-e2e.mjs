// Regression: run the PRODUCTION identify pipeline (localize -> pHash shortlist -> ORB re-rank ->
// fuse) against real playmat camera frames in tools/test-frames/, clicking the actual card centers.
// Renders each frame into a fake video feed in headless Chromium. Needs `npm run dev` (BASE_URL).
import { readFileSync, cpSync, existsSync } from 'node:fs';
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL || 'http://localhost:5173';
// Expose frames under public/ so the page can load them same-origin.
for (const f of ['above-1.png', 'above-2.png']) {
  const dst = `apps/web/public/_tf-${f}`;
  if (!existsSync(dst)) cpSync(`tools/test-frames/${f}`, dst);
}

// frame -> [{label, expectedId, x, y}] at detected card-quad centers. These are the cards that
// localize cleanly from real frames; ORB then identifies them. (Heavily-angled cards and landscape
// Location cards localize poorly in these frames — a known localization gap, tracked separately.)
const CASES = {
  'above-1.png': [
    { label: 'hotpotato', id: 'Azurite_Sea_195_Hot_Potato', x: 354, y: 428 },
  ],
  'above-2.png': [
    { label: 'sunglasses', id: 'Azurite_Sea_202_Sunglasses', x: 330, y: 440 },
  ],
};

const browser = await chromium.launch();
const page = await browser.newPage();
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
if (process.env.VERBOSE) page.on('console', (m) => { const t = m.text(); if (/identify|cv found|NO quad|ORB/.test(t)) console.log('  ·', t); });
await page.goto(BASE + '/');

// Warm the worker + ORB blob once.
await page.evaluate(async () => {
  const { warmCv, orbReadyNow, cvReadyWithin } = await import('/src/identify/opencv.ts');
  warmCv();
  await cvReadyWithin(20000);
  for (let i = 0; i < 60 && !orbReadyNow(); i++) await new Promise((r) => setTimeout(r, 500));
  return orbReadyNow();
});

let pass = 0, total = 0;
for (const [frame, pts] of Object.entries(CASES)) {
  for (const pt of pts) {
    total++;
    const got = await page.evaluate(async ({ frame, pt }) => {
      const pipeline = await import('/src/identify/pipeline.ts');
      const cardData = await import('/@fs/Users/brevin/Developer/LorcanaTable/packages/card-data/src/index.ts');
      const { buildCatalogIndex } = await import('/src/identify/catalogIndex.ts');
      const index = buildCatalogIndex(cardData.cards, cardData.sets);
      const img = new Image();
      await new Promise((r, j) => { img.onload = r; img.onerror = j; img.src = '/_tf-' + frame; });
      const stage = document.createElement('canvas');
      stage.width = img.naturalWidth; stage.height = img.naturalHeight;
      stage.getContext('2d').drawImage(img, 0, 0);
      const video = document.createElement('video');
      video.muted = true;
      video.srcObject = stage.captureStream(8);
      video.style.cssText = `position:fixed;left:0;top:0;width:${stage.width}px;height:${stage.height}px;object-fit:cover`;
      document.body.appendChild(video);
      await video.play();
      await new Promise((r) => setTimeout(r, 250));
      const r = await pipeline.identifyAt(video, pt.x, pt.y, index);
      video.remove();
      return r ? { id: r.cardId, name: r.name, conf: +r.confidence.toFixed(2), src: r.source } : null;
    }, { frame, pt });
    const ok = got && got.id === pt.id;
    if (ok) pass++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${frame} @${pt.label}: -> ${got ? `${got.id} (${got.conf}, ${got.src})` : 'null'}`);
  }
}
console.log(`\n${pass}/${total} passed`);
await browser.close();
process.exit(pass === total ? 0 : 1);
