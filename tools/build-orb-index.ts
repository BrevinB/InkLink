// Precompute ORB feature descriptors for every local card image -> packages/phash/src/generated/
// orb-descriptors.bin (all 32-byte descriptors, then one (x, y) byte pair per descriptor giving its
// position on the card) + orb-index.json (cardId -> [rowOffset, rowCount, land]). The runtime two-stage matcher (pHash shortlist -> ORB re-rank) needs these: pHash is
// a near-duplicate hash that fails on photos of physical cards, but ORB matches local art features
// that survive lighting/glare/perspective (see RECOGNITION.md). Needs sharp + opencv-js (Node).
//
// MUST mirror the runtime: descriptors are computed on a FLAT_W x FLAT_H grayscale image, exactly
// what cv-worker.js's localizeAndFlatten produces, so query and train descriptors are comparable.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import sharp from 'sharp';

const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const cv: any = require('@techstark/opencv-js');

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO = join(__dirname, '..');
const LEGACY_ROOT =
  process.env.LEGACY_ROOT || '/Users/brevin/Developer/Inkwell Keeper/Inkwell Keeper';
const IMG_ROOT = join(LEGACY_ROOT, 'Resources', 'CardImages');
const INCLUDE_REMOTE = process.env.INCLUDE_REMOTE_IMAGES === '1';
const REMOTE_CACHE_DIR = process.env.REMOTE_CACHE_DIR || '/tmp/inklink-card-index-cache';

// Must match apps/web/src/identify/cardGeometry.ts. A card is matched in the frame its ART FILE is
// oriented in (tagged per card in the index). Location cards read sideways but their scans are
// stored portrait, so go by the image's own shape, never the card type.
const FLAT_W = 350;
const FLAT_H = 489;
const LAND_W = 489;
const LAND_H = 350;
// Catalog keypoint budget: trades descriptor-blob size (KEYPOINTS x 32 bytes x ~2331 cards) against
// match discrimination. 150 keeps the right card well clear of the noise floor while holding the
// shipped blob near ~11MB (lazy-loaded once, alongside the OpenCV chunk).
const KEYPOINTS = 150;
// A card on a table feed is only ~150-250px wide before it's flattened, so it has none of a scan's
// fine detail. Softening the scan to a similar resolution first keeps ORB from spending the
// keypoint budget on features the camera can never see.
const SOFT_W = 250;

const manifest = JSON.parse(
  readFileSync(join(REPO, 'packages/card-data/src/generated/manifest.json'), 'utf8'),
) as {
  images: Record<
    string,
    { hasLocal: boolean; localDir?: string; localFile?: string; remote?: string | null }
  >;
};

function ready(): Promise<void> {
  return new Promise((res) => {
    if (cv.Mat) return res();
    cv.onRuntimeInitialized = () => res();
  });
}

async function imagePath(
  cardId: string,
  image: (typeof manifest.images)[string],
): Promise<string | null> {
  if (image.hasLocal && image.localDir && image.localFile) {
    const local = join(IMG_ROOT, image.localDir, image.localFile);
    if (existsSync(local)) return local;
  }
  if (!INCLUDE_REMOTE || !image.remote) return null;

  mkdirSync(REMOTE_CACHE_DIR, { recursive: true });
  const safeId = cardId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 180);
  const cached = join(REMOTE_CACHE_DIR, `${safeId}.img`);
  if (existsSync(cached)) return cached;
  const response = await fetch(image.remote);
  if (!response.ok) throw new Error(`image download returned ${response.status}`);
  writeFileSync(cached, Buffer.from(await response.arrayBuffer()));
  return cached;
}

async function main() {
  await ready();
  const orb = new cv.ORB(KEYPOINTS);
  const ids = Object.keys(manifest.images);
  const chunks: Buffer[] = [];
  const positions: Buffer[] = [];
  // [rowOffset, rowCount, land] — land=1 means descriptors come from a landscape flatten.
  const indexMap: Record<string, [number, number, number]> = {};
  let rowOffset = 0;
  let landscape = 0;
  let hashed = 0;
  let skipped = 0;
  let failed = 0;

  for (let i = 0; i < ids.length; i++) {
    const cardId = ids[i]!;
    const m = manifest.images[cardId]!;
    if (i % 200 === 0) process.stdout.write(`  ${i}/${ids.length} (${hashed} hashed)\r`);
    let mat: any, des: any, kp: any, mask: any;
    try {
      const path = await imagePath(cardId, m);
      if (!path) {
        skipped++;
        continue;
      }
      const meta = await sharp(path).metadata();
      const land = (meta.width ?? 0) > (meta.height ?? 0);
      const w = land ? LAND_W : FLAT_W;
      const h = land ? LAND_H : FLAT_H;
      const soft = await sharp(path)
        .resize(Math.round((w * SOFT_W) / FLAT_W), Math.round((h * SOFT_W) / FLAT_W), { fit: 'fill' })
        .grayscale()
        .png()
        .toBuffer();
      const data = await sharp(soft)
        .resize(w, h, { fit: 'fill', kernel: 'linear' })
        .grayscale()
        .raw()
        .toBuffer(); // 1 channel, w*h bytes
      mat = new cv.Mat(h, w, cv.CV_8UC1);
      mat.data.set(data);
      des = new cv.Mat();
      kp = new cv.KeyPointVector();
      mask = new cv.Mat();
      orb.detectAndCompute(mat, mask, kp, des);
      const rows = des.rows;
      if (rows > 0) {
        // des is CV_8U, rows x 32. Copy its bytes.
        const bytes = Buffer.from(des.data.slice(0, rows * 32));
        chunks.push(bytes);
        const at = Buffer.alloc(rows * 2);
        for (let r = 0; r < rows; r++) {
          const { pt } = kp.get(r);
          at[r * 2] = Math.round((pt.x / w) * 255);
          at[r * 2 + 1] = Math.round((pt.y / h) * 255);
        }
        positions.push(at);
        indexMap[cardId] = [rowOffset, rows, land ? 1 : 0];
        rowOffset += rows;
        hashed++;
        if (land) landscape++;
      } else {
        skipped++;
      }
    } catch (err) {
      failed++;
      if (failed <= 5) console.warn(`\n  fail ${cardId}: ${(err as Error).message}`);
    } finally {
      mat?.delete();
      des?.delete();
      kp?.delete();
      mask?.delete();
    }
  }

  const blob = Buffer.concat([...chunks, ...positions]);
  const outDir = join(REPO, 'packages/phash/src/generated');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'orb-descriptors.bin'), blob);
  writeFileSync(
    join(outDir, 'orb-index.json'),
    JSON.stringify({
      generatedAt: new Date().toISOString(),
      keypoints: KEYPOINTS,
      flatW: FLAT_W,
      flatH: FLAT_H,
      landW: LAND_W,
      landH: LAND_H,
      descriptorBytes: 32,
      positionBytes: 2,
      totalRows: rowOffset,
      count: hashed,
      cards: indexMap,
    }),
  );
  console.log(
    `\n✓ ORB index: ${hashed} cards (${landscape} landscape), ${rowOffset} descriptors, ${(blob.length / 1e6).toFixed(1)}MB`,
  );
  console.log(`  ${skipped} skipped (no image / no features), ${failed} failed`);
  console.log(`  output: ${join(outDir, 'orb-descriptors.bin')} + orb-index.json`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
