#!/usr/bin/env node
// Phase 0 smoke test: load the generated catalog + manifest (+ hash index if built) and print
// counts / sanity checks. Dep-free. Exits non-zero if a core invariant fails.

import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const GEN = join(__dirname, '..', 'src', 'generated');
const HASH = join(__dirname, '..', '..', 'phash', 'src', 'generated', 'index.json');

const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
let failures = 0;
const check = (cond, msg) => {
  console.log(`  ${cond ? '✓' : '✗'} ${msg}`);
  if (!cond) failures++;
};

console.log('InkLink Phase 0 smoke test\n');

const catalog = read(join(GEN, 'catalog.json'));
const setsFile = read(join(GEN, 'sets.json'));
const manifest = read(join(GEN, 'manifest.json'));
const cards = catalog.cards;

console.log(`Catalog: ${cards.length} cards · ${setsFile.count} sets`);
console.log(`Images:  ${manifest.withLocal} local · ${manifest.withoutLocal} remote-only\n`);

check(cards.length > 2500, `catalog has > 2500 cards (${cards.length})`);
check(setsFile.count === 19, `19 sets (${setsFile.count})`);
check(cards.every((c) => c.id), 'every card has an id');
check(new Set(cards.map((c) => c.id)).size === cards.length, 'all card ids are unique');
check(
  setsFile.sets.reduce((n, s) => n + s.cardCount, 0) === cards.length,
  'set cardCounts sum to catalog size',
);
check(
  Object.keys(manifest.images).length === cards.length,
  'manifest covers every card',
);
check(cards.every((c) => manifest.images[c.id]?.remote || !c.remoteImageUrl),
  'every card with a remote URL is in the manifest');

// Canonical setCode fixes (the ones the plan/sets.json got wrong).
const code = (slug) => cards.find((c) => c.setId === slug)?.setCode;
check(code('ursulas_return') === 'TUR', `Ursula's Return code is TUR (got ${code('ursulas_return')})`);
check(code('archazias_island') === 'ARI', `Archazia's Island code is ARI (got ${code('archazias_island')})`);
check(code('winterspell') === 'WIN', `Winterspell code is WIN (got ${code('winterspell')})`);

// Image-less sets are remote-only.
const imagelessLocal = cards.filter(
  (c) => ['epcot_festival_of_the_arts', 'promo_set_3', 'lorcana_challenge_year_3', 'winterspell', 'wilds_unknown'].includes(c.setId) && manifest.images[c.id]?.hasLocal,
);
check(imagelessLocal.length === 0, 'the 5 image-less sets have no local images');

if (existsSync(HASH)) {
  const idx = read(HASH);
  console.log(`\nHash index: ${idx.count} hashes (${idx.hashBits}-bit)`);
  check(idx.count > 2000, `hash index has > 2000 entries (${idx.count})`);
  check(idx.entries.every((e) => /^[0-9a-f]{16}$/.test(e.hash)), 'all hashes are 16-char hex');
} else {
  console.log('\nHash index: not built yet (run `pnpm build:hash-index`).');
}

console.log(`\n${failures === 0 ? 'PASS' : `FAIL (${failures})`}`);
process.exit(failures === 0 ? 0 : 1);
