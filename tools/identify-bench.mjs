// Accuracy + speed benchmark: run the PRODUCTION click-to-identify pipeline on real table photos,
// clicking every hand-labelled card (quad = its corners) at a repeatable random spot, since people
// don't aim for the middle; CLICK=center clicks the centre instead. Labels are in tools/bench/real-cards.json; the
// photos themselves are private and gitignored (tools/ml/realdata). Same-name reprints share art,
// so scoring is by card name.
//   npm run dev   (another terminal), then:   node tools/identify-bench.mjs
// Env: BASE_URL, LIMIT=n (evenly spaced subset), OUT=file.json (per-card results),
//      MIN_TOP3=0.9 (exit non-zero below this top-3 rate)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const BASE = (process.env.BASE_URL || 'http://localhost:5173').replace(/\/$/, '');
const FRAMES = resolve('tools/ml/realdata');
const CARD_DATA = `/@fs${resolve('packages/card-data/src/index.ts')}`;
let cases = JSON.parse(readFileSync('tools/bench/real-cards.json', 'utf8'));
if (!existsSync(FRAMES)) {
  console.error(`No photos at ${FRAMES} — they are not in git.`);
  process.exit(2);
}
// Seeded, so runs are comparable. u, v = position across the card, kept 15% in from its edges.
let seed = Number(process.env.SEED || 7);
const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
for (const c of cases) {
  const [u, v] = [0.15 + 0.7 * rand(), 0.15 + 0.7 * rand()];
  const [w, h] = process.env.CLICK === 'center' ? [0.5, 0.5] : [u, v];
  const [a, b, d, e] = c.quad;
  const at = (i) => (a[i] * (1 - w) + b[i] * w) * (1 - h) + (e[i] * (1 - w) + d[i] * w) * h;
  c.x = Math.round(at(0));
  c.y = Math.round(at(1));
}
const limit = Number(process.env.LIMIT || cases.length);
if (limit < cases.length) {
  cases = Array.from({ length: limit }, (_, i) => cases[Math.floor((i * cases.length) / limit)]);
}

const browser = await chromium.launch();
const page = await browser.newPage();
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
if (process.env.VERBOSE) page.on('console', (m) => console.log('  ·', m.text().slice(0, 900)));
await page.route('**/__bench/*', (route) =>
  route.fulfill({ path: resolve(FRAMES, route.request().url().split('/').pop()) }),
);
// First visit makes Vite optimize dependencies, which can reload the page under us; start fresh after.
await page.goto(BASE + '/');
await page.evaluate(() => import('/src/identify/pipeline.ts')).catch(() => {});
await page.waitForTimeout(4000);
await page.goto(BASE + '/');
await page.evaluate(async (cardDataUrl) => {
  const cardData = await import(cardDataUrl);
  const { buildCatalogIndex } = await import('/src/identify/catalogIndex.ts');
  const cv = await import('/src/identify/opencv.ts');
  const pipeline = await import('/src/identify/pipeline.ts');
  const index = buildCatalogIndex(cardData.cards, cardData.sets);
  cv.warmCv();
  await cv.cvReadyWithin(30_000);
  for (let i = 0; i < 120 && !cv.orbReadyNow(); i++) await new Promise((r) => setTimeout(r, 250));
  if (!cv.orbReadyNow()) throw new Error('ORB descriptors never loaded');
  await new Promise((r) => setTimeout(r, 3000)); // let the ML localizer finish loading
  window.__bench = async ({ frame, x, y }) => {
    const img = new Image();
    img.src = `/__bench/${frame}`;
    await img.decode();
    const stage = document.createElement('canvas');
    stage.width = img.naturalWidth;
    stage.height = img.naturalHeight;
    const ctx = stage.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const video = document.createElement('video');
    video.muted = true;
    video.srcObject = stage.captureStream(8);
    video.style.cssText = `position:fixed;left:0;top:0;width:${stage.width}px;height:${stage.height}px;max-width:none;object-fit:cover`; // undo Tailwind preflight
    document.body.appendChild(video);
    await video.play();
    await new Promise((r) => setTimeout(r, 200));
    const t = performance.now();
    const r = await pipeline.identifyAt(video, x, y, index);
    const ms = performance.now() - t;
    video.srcObject.getTracks().forEach((track) => track.stop());
    video.remove();
    if (!r) return { ms, top: null, alternates: [] };
    return {
      ms,
      top: r.name,
      confidence: r.confidence,
      source: r.source,
      alternates: r.alternates.map((a) => index.byId.get(a.cardId)?.name),
    };
  };
}, CARD_DATA);

const same = (a, b) => a?.toLowerCase() === b.toLowerCase();
const results = [];
for (const c of cases) {
  const r = await page.evaluate((arg) => window.__bench(arg), c);
  const top1 = same(r.top, c.name);
  results.push({ ...c, ...r, top1, top3: top1 || r.alternates.slice(0, 2).some((n) => same(n, c.name)) });
}
await browser.close();

const n = results.length;
const pct = (k) => `${k}/${n} (${((100 * k) / n).toFixed(1)}%)`;
const count = (f) => results.filter(f).length;
const ms = results.map((r) => r.ms).sort((a, b) => a - b);
const top3 = count((r) => r.top3);
console.log(`cards            ${n} (${new Set(results.map((r) => r.name)).size} distinct)`);
console.log(`top-1            ${pct(count((r) => r.top1))}`);
console.log(`top-3            ${pct(top3)}`);
console.log(`no answer        ${pct(count((r) => !r.top))}`);
console.log(`confident wrong  ${pct(count((r) => r.top && !r.top1 && r.confidence >= 0.6))}`);
console.log(`time             median ${Math.round(ms[n >> 1])}ms, p90 ${Math.round(ms[Math.floor(n * 0.9)])}ms`);
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(results, null, 1));
process.exit(top3 / n >= Number(process.env.MIN_TOP3 || 0) ? 0 : 1);
