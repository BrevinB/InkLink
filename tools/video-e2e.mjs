// Real browsers in one room, checking that video, audio and recovery work end to end.
//   npm run dev, then:  BASE_URL=http://localhost:5173 node tools/video-e2e.mjs
//   or the live site:   BASE_URL=https://... node tools/video-e2e.mjs
// Cameras show a real table photo, so the last step identifies a card off another player's feed.
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const BASE = (process.env.BASE_URL || 'http://localhost:5173').replace(/\/$/, '');
const photo = readFileSync(new URL('./test-frames/above-1.png', import.meta.url)).toString('base64');
const browser = await chromium.launch({
  args: [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
  ],
});

let failed = 0;
async function check(label, fn, timeout = 25_000) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    last = await fn().catch((err) => err.message);
    if (last === true) return console.log(`PASS ${label} (${((Date.now() - start) / 1000).toFixed(1)}s)`);
    await new Promise((r) => setTimeout(r, 200));
  }
  failed++;
  console.log(`FAIL ${label}: ${JSON.stringify(last)}`);
}

async function open(url) {
  const context = await browser.newContext({
    viewport: { width: 1600, height: 900 },
    permissions: ['camera', 'microphone'],
  });
  await context.addInitScript((data) => {
    localStorage.setItem('inklink.setupSeen', '1');
    const devices = navigator.mediaDevices;
    const real = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async (want) => {
      if (!want.video) return real(want);
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const canvas = Object.assign(document.createElement('canvas'), { width: 1920, height: 1080 });
      const ctx = canvas.getContext('2d');
      const draw = () => ctx.drawImage(img, 0, 0, 1920, 1080);
      draw();
      setInterval(draw, 50);
      return canvas.captureStream(20);
    };
  }, photo);
  const page = await context.newPage();
  page.on('console', (m) => /\[media\]/.test(m.text()) && console.log('   ', m.text().slice(0, 200)));
  await page.goto(url);
  return page;
}

async function join(page, name) {
  const input = page.getByRole('textbox').first();
  await input.fill(name);
  await page.getByRole('button', { name: /join table/i }).click();
}

/** Remote feeds actually advancing, not just present. */
const playing = async (page) => {
  const times = () =>
    page.$$eval('[data-identity] video', (vs) => vs.slice(1).map((v) => (v.videoWidth ? v.currentTime : -1)));
  const before = await times();
  await page.waitForTimeout(500);
  return (await times()).filter((t, i) => t > (before[i] ?? 0)).length;
};
const sees = (page, n) => async () => {
  const got = await playing(page);
  return got === n || `${got} feeds playing, wanted ${n}`;
};

const ann = await open(BASE);
await ann.getByRole('button', { name: /create a room/i }).click();
await ann.waitForURL(/\/room\//);
const url = ann.url();
const bob = await open(url);
await join(ann, 'Ann');
await join(bob, 'Bob');
await check('Ann sees Bob', sees(ann, 1));
await check('Bob sees Ann', sees(bob, 1));

await ann.getByRole('button', { name: 'Mic off' }).click();
await check('Bob hears Ann', () =>
  bob.evaluate(async () => {
    const el = document.querySelector('body > audio');
    if (!el) return 'no audio element';
    const analyser = new AudioContext().createAnalyser();
    analyser.context.createMediaStreamSource(el.srcObject).connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 50));
      analyser.getFloatTimeDomainData(buf);
      if (buf.some((v) => Math.abs(v) > 0.01)) return true;
    }
    return 'silence';
  }),
);

const cat = await open(url);
await join(cat, 'Cat');
await check('Cat sees both', sees(cat, 2));
await check('Ann sees both', sees(ann, 2));

await bob.reload();
await join(bob, 'Bob');
await check('Bob refreshes and sees both', sees(bob, 2));
await check('Ann sees Bob again', sees(ann, 2));

await cat.getByRole('button', { name: 'Leave' }).click();
await check('Cat leaves; Ann sees only Bob', sees(ann, 1));

if (process.env.PAUSE_MS) {
  console.log('PAUSED'); // for breaking a server by hand
  await ann.waitForTimeout(Number(process.env.PAUSE_MS));
  await check('Ann still sees Bob', sees(ann, 1), 60_000);
  await check('Bob still sees Ann', sees(bob, 1), 60_000);
}

// The local stand-in re-encodes and rarely reaches full size; the real service must.
const sharp = BASE.includes('localhost') ? 640 : 1280;
await check("Bob's feed arrives sharp", async () => {
  const width = await ann.$$eval('[data-identity] video', (vs) => vs[1].videoWidth);
  return width >= sharp || `${width}px wide`;
});
// The photo's Sunglasses card. Tiles crop with object-cover, so map photo -> screen.
const spot = await ann.$$eval('[data-identity] video', (vs) => {
  const v = vs[1];
  const r = v.getBoundingClientRect();
  const k = Math.max(r.width / v.videoWidth, r.height / v.videoHeight);
  return { cx: r.x + r.width / 2, cy: r.y + r.height / 2, w: v.videoWidth * k, h: v.videoHeight * k };
});
const [fx, fy] = [0.515, 0.6];
await ann.mouse.click(spot.cx + (fx - 0.5) * spot.w, spot.cy + (fy - 0.5) * spot.h);
await check("Ann identifies a card in Bob's feed", async () => {
  const text = await ann.locator('aside').first().innerText();
  return text.includes('Sunglasses') || text.slice(0, 120);
}, 60_000);
await check('The card image loads', () =>
  ann.$$eval('aside img', (imgs) => (imgs.length > 0 && imgs[0].naturalWidth > 100) || imgs.map((i) => i.src).join()),
);
if (process.env.SHOT) await ann.screenshot({ path: process.env.SHOT });

await browser.close();
console.log(failed ? `${failed} FAILED` : 'ALL PASS');
process.exit(failed ? 1 : 0);
