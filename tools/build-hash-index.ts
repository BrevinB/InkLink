// One-time precompute: pHash every local card image -> packages/phash/src/generated/index.json.
// Needs `sharp` (decodes AVIF + jpg). Run with: pnpm build:hash-index
// Reads local images from the legacy Ink Well Keeper cache (LEGACY_ROOT), keyed by the
// card-data image manifest. Cards without a local image are skipped (logged).

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { computePHash, HASH_INPUT, type HashEntry } from '../packages/phash/src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO = join(__dirname, '..');
const LEGACY_ROOT =
  process.env.LEGACY_ROOT || '/Users/brevin/Developer/Inkwell Keeper/Inkwell Keeper';
const IMG_ROOT = join(LEGACY_ROOT, 'Resources', 'CardImages');
const INCLUDE_REMOTE = process.env.INCLUDE_REMOTE_IMAGES === '1';
const REMOTE_CACHE_DIR = process.env.REMOTE_CACHE_DIR || '/tmp/inklink-card-index-cache';

const manifest = JSON.parse(
  readFileSync(join(REPO, 'packages/card-data/src/generated/manifest.json'), 'utf8'),
) as {
  images: Record<
    string,
    {
      hasLocal: boolean;
      localDir?: string;
      localFile?: string;
      remote?: string | null;
      variant: string;
    }
  >;
};
const catalog = JSON.parse(
  readFileSync(join(REPO, 'packages/card-data/src/generated/catalog.json'), 'utf8'),
) as { cards: Array<{ id: string; setCode: string; cardNumber: number | null }> };
const cardMeta = new Map(catalog.cards.map((c) => [c.id, c]));

async function hashFile(path: string): Promise<string> {
  // MUST mirror the runtime canvas path (apps/web/src/identify/canvasGray.ts): resize the COLOR
  // image to HASH_INPUT² first, then apply Rec.601 luma — NOT sharp's .grayscale() (Rec.709) before
  // a Lanczos resize. Matching weights + resize order is worth ~10 bits of Hamming budget per match.
  const { data } = await sharp(path)
    .resize(HASH_INPUT, HASH_INPUT, { fit: 'fill', kernel: 'cubic' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true }); // 3 channels (RGB)
  const gray = new Uint8Array(HASH_INPUT * HASH_INPUT);
  for (let i = 0, p = 0; i < gray.length; i++, p += 3) {
    gray[i] = (0.299 * data[p]! + 0.587 * data[p + 1]! + 0.114 * data[p + 2]!) | 0;
  }
  return computePHash(gray);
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
  const entries: HashEntry[] = [];
  let skipped = 0;
  let failed = 0;
  const ids = Object.keys(manifest.images);
  let i = 0;
  for (const cardId of ids) {
    const m = manifest.images[cardId]!;
    if (++i % 250 === 0) process.stdout.write(`  ${i}/${ids.length}\r`);
    try {
      const path = await imagePath(cardId, m);
      if (!path) {
        skipped++;
        continue;
      }
      const hash = await hashFile(path);
      const meta = cardMeta.get(cardId);
      entries.push({
        cardId,
        setCode: meta?.setCode ?? '',
        cardNumber: meta?.cardNumber ?? null,
        variant: m.variant,
        hash,
      });
    } catch (err) {
      failed++;
      if (failed <= 5) console.warn(`\n  fail ${cardId}: ${(err as Error).message}`);
    }
  }

  const outDir = join(REPO, 'packages/phash/src/generated');
  mkdirSync(outDir, { recursive: true });
  const file = {
    generatedAt: new Date().toISOString(),
    hashInput: HASH_INPUT,
    hashBits: 64,
    count: entries.length,
    entries,
  };
  writeFileSync(join(outDir, 'index.json'), JSON.stringify(file));
  console.log(
    `\n✓ hash index: ${entries.length} hashed, ${skipped} skipped (no usable image), ${failed} failed`,
  );
  console.log(`  output: ${join(outDir, 'index.json')}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
