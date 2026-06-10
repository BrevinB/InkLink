// Headless end-to-end identify: render a real card image into a fake "video feed" (canvas
// captureStream), click its center, and check the pipeline returns the right card.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';

const LEGACY = process.env.LEGACY_ROOT || '/Users/brevin/Developer/Inkwell Keeper/Inkwell Keeper';
const manifest = JSON.parse(
  readFileSync('packages/card-data/src/generated/manifest.json', 'utf8'),
).images;
const catalog = JSON.parse(readFileSync('packages/card-data/src/generated/catalog.json', 'utf8')).cards;
const PROBES = [
  { setId: 'the_first_chapter', num: 1, rot: 0.06 },
  { setId: 'azurite_sea', num: 40, rot: -0.15 },
  { setId: 'fabled', num: 120, rot: 0.3 },
  { setId: 'rise_of_the_floodborn', num: 60, rot: 0 },
];
const cases = PROBES.map(({ setId, num, rot }) => {
  const card = catalog.find(
    (c) => c.setId === setId && c.cardNumber === num && c.variant === 'Normal' && manifest[c.id]?.hasLocal,
  );
  const m = manifest[card.id];
  const filePath = join(LEGACY, 'Resources/CardImages', m.localDir, m.localFile);
  const ext = m.localFile.split('.').pop();
  return {
    expectedId: card.id,
    name: card.name,
    rot,
    dataUrl: `data:image/${ext === 'jpg' ? 'jpeg' : ext};base64,${readFileSync(filePath).toString('base64')}`,
  };
});

const browser = await chromium.launch();
const page = await browser.newPage();
page.on('console', (m) => console.log(`[page:${m.type()}]`, m.text()));
page.on('pageerror', (e) => console.log('[pageerror]', e.message));

await page.goto(process.env.BASE_URL || 'http://localhost:5173/');
let pass = 0;
for (const tc of cases) {
  const got = await page.evaluate(async ({ dataUrl, expectedId, rot }) => {
    const cardData = await import('/@fs/Users/brevin/Developer/LorcanaTable/packages/card-data/src/index.ts');
    const pipeline = await import('/src/identify/pipeline.ts');
    const { buildCatalogIndex } = await import('/src/identify/catalogIndex.ts');
    const index = buildCatalogIndex(cardData.cards, cardData.sets);

    const img = new Image();
    await new Promise((res, rej) => {
      img.onload = res;
      img.onerror = rej;
      img.src = dataUrl;
    });

    const stage = document.createElement('canvas');
    stage.width = 1280;
    stage.height = 720;
    const ctx = stage.getContext('2d');
    ctx.fillStyle = '#234'; // playmat-ish background
    ctx.fillRect(0, 0, 1280, 720);
    ctx.save();
    ctx.translate(500, 360);
    ctx.rotate(rot);
    const ch = 420;
    const cw = ch * (63 / 88);
    ctx.drawImage(img, -cw / 2, -ch / 2, cw, ch);
    ctx.restore();

    const video = document.createElement('video');
    video.muted = true;
    video.srcObject = stage.captureStream(10);
    video.style.cssText = 'position:fixed;left:0;top:0;width:1280px;height:720px;object-fit:cover';
    document.body.appendChild(video);
    await video.play();
    await new Promise((r) => setTimeout(r, 300));

    const r = await pipeline.identifyAt(video, 500, 360, index);
    video.remove();
    return r;
  }, tc);
  // Same-name reprints are visually identical (only the tiny collector line differs) — pHash
  // picking a different printing of the same card is correct behavior, not a miss.
  const ok = got?.cardId === tc.expectedId || got?.name === tc.name;
  if (ok) pass++;
  console.log(
    ok ? 'PASS' : 'FAIL',
    `rot=${tc.rot}`,
    tc.name,
    '→',
    got?.cardId ?? 'null',
    got ? `conf=${got.confidence.toFixed(2)} src=${got.source}` : '',
  );
}
console.log(`${pass}/${cases.length} passed`);
await browser.close();
process.exit(pass === cases.length ? 0 : 1);
