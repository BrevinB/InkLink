#!/usr/bin/env node
// Merge the 19 legacy Ink Well Keeper per-set JSON files into one normalized catalog,
// a canonical set table, and an image manifest. Pure Node built-ins (no deps) so it runs
// before any install. See docs/DATA-NOTES.md for why the source data is the way it is.
//
// Usage:  node packages/card-data/scripts/build-catalog.mjs
// Env:    LEGACY_ROOT=/path/to/Inkwell Keeper/Inkwell Keeper   (overrides default)

import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PKG_DIR = join(__dirname, '..');
const OUT_DIR = join(PKG_DIR, 'src', 'generated');

const LEGACY_ROOT =
  process.env.LEGACY_ROOT ||
  '/Users/brevin/Developer/Inkwell Keeper/Inkwell Keeper';
const DATA_DIR = join(LEGACY_ROOT, 'Data');
const IMG_ROOT = join(LEGACY_ROOT, 'Resources', 'CardImages');

// Canonical set table. `code` = the joinable setCode (uniqueId prefix), which differs from
// sets.json for several sets. `imgCodes` = on-disk image filename prefixes to try (in order),
// beyond `code`. Numeric img codes are the legacy `<setNumber>-NNN-normal` scheme (first 3 sets).
// `images:false` => remote (Lorcast CDN) only. See docs/DATA-NOTES.md.
const SETS = [
  { slug: 'the_first_chapter',          name: 'The First Chapter',          code: 'TFC', setNumber: 1,  release: 1,  images: true,  imgCodes: ['1'] },
  { slug: 'promo_set_1',                name: 'Promo Set 1',                code: 'P1',  setNumber: 99, release: 2,  images: true,  imgCodes: [], promo: true },
  { slug: 'rise_of_the_floodborn',      name: 'Rise of the Floodborn',      code: 'ROF', setNumber: 2,  release: 3,  images: true,  imgCodes: ['2'] },
  { slug: 'into_the_inklands',          name: 'Into the Inklands',          code: 'ITI', setNumber: 3,  release: 4,  images: true,  imgCodes: ['INK', '3'] },
  { slug: 'ursulas_return',             name: "Ursula's Return",            code: 'TUR', setNumber: 4,  release: 5,  images: true,  imgCodes: ['URS', 'URs'] },
  { slug: 'challenge_promo',            name: 'Challenge Promo',            code: 'CP',  setNumber: 99, release: 6,  images: true,  imgCodes: ['cp'], promo: true },
  { slug: 'shimmering_skies',           name: 'Shimmering Skies',           code: 'SSK', setNumber: 5,  release: 7,  images: true,  imgCodes: [] },
  { slug: 'promo_set_2',                name: 'Promo Set 2',                code: 'P2',  setNumber: 99, release: 8,  images: true,  imgCodes: [], promo: true },
  { slug: 'd23_collection',             name: 'D23 Collection',             code: 'D23', setNumber: 99, release: 9,  images: true,  imgCodes: [], promo: true },
  { slug: 'azurite_sea',                name: 'Azurite Sea',                code: 'AZS', setNumber: 6,  release: 10, images: true,  imgCodes: [] },
  { slug: 'epcot_festival_of_the_arts', name: 'EPCOT Festival of the Arts', code: 'EFA', setNumber: 99, release: 11, images: false, imgCodes: ['DIS'], promo: true },
  { slug: 'fabled',                     name: 'Fabled',                     code: 'FAB', setNumber: 9,  release: 12, images: true,  imgCodes: [] },
  { slug: 'archazias_island',           name: "Archazia's Island",          code: 'ARI', setNumber: 7,  release: 13, images: true,  imgCodes: ['ARC'] },
  { slug: 'promo_set_3',                name: 'Promo Set 3',                code: 'P3',  setNumber: 99, release: 14, images: false, imgCodes: [], promo: true },
  { slug: 'reign_of_jafar',             name: 'Reign of Jafar',             code: 'ROJ', setNumber: 8,  release: 15, images: true,  imgCodes: [] },
  { slug: 'whispers_in_the_well',       name: 'Whispers in the Well',       code: 'WIW', setNumber: 10, release: 16, images: true,  imgCodes: [] },
  { slug: 'lorcana_challenge_year_3',   name: 'Lorcana Challenge Year 3',   code: 'C2',  setNumber: 99, release: 17, images: false, imgCodes: [], promo: true },
  { slug: 'winterspell',                name: 'Winterspell',                code: 'WIN', setNumber: 11, release: 18, images: false, imgCodes: ['11'] },
  { slug: 'wilds_unknown',              name: 'Wilds Unknown',              code: 'WU',  setNumber: 12, release: 19, images: false, imgCodes: [] },
];

// Printed base-set total shown on the collector line (e.g. "47/204"). From the legacy sets.json
// metadata (official base size), used only as a fuzzy fallback for collector-number matching.
const PRINTED_TOTAL = {
  the_first_chapter: 204, promo_set_1: 42, rise_of_the_floodborn: 204, into_the_inklands: 204,
  ursulas_return: 204, challenge_promo: 9, shimmering_skies: 204, promo_set_2: 34,
  d23_collection: 6, azurite_sea: 204, epcot_festival_of_the_arts: 3, fabled: 204,
  archazias_island: 204, promo_set_3: 48, reign_of_jafar: 204, whispers_in_the_well: 204,
  lorcana_challenge_year_3: 14, winterspell: 184, wilds_unknown: 204,
};

const pad3 = (n) => String(n).padStart(3, '0');

// Build a lowercased-filename -> real-filename map for a set's image dir (filesystem ground
// truth; robust to the URS/TUR/ARC/cp/legacy-numeric mess instead of guessing).
function loadImageDir(slug) {
  const dir = join(IMG_ROOT, slug);
  if (!existsSync(dir)) return null;
  const map = new Map();
  for (const f of readdirSync(dir)) {
    if (f.startsWith('.')) continue;
    map.set(f.toLowerCase(), f);
  }
  return map;
}

// Find the best local image file for a card. Returns { file, ext } or null.
// Prefers avif over jpg; tries canonical + alternate codes; base variant tries '' and '-normal'.
function resolveLocalImage(card, set, dirMap) {
  if (!dirMap) return null;
  const variant = (card.variant || 'Normal');
  const isBase = variant.toLowerCase() === 'normal';
  const variantSuffixes = isBase ? ['', '-normal'] : ['-' + variant.toLowerCase()];

  // Number tokens to try: zero-padded cardNumber, plus the uniqueId suffix (handles promo
  // tokens like P1-25ja that aren't a plain %03d number).
  const numberTokens = [];
  if (card.cardNumber !== null && card.cardNumber !== undefined) numberTokens.push(pad3(card.cardNumber));
  if (card.uniqueId && card.uniqueId.includes('-')) {
    const suffix = card.uniqueId.slice(card.uniqueId.indexOf('-') + 1);
    if (suffix && !numberTokens.includes(suffix)) numberTokens.push(suffix);
  }
  if (numberTokens.length === 0) return null;

  const codes = [set.code, ...set.imgCodes];
  const exts = ['avif', 'jpg'];

  for (const code of codes) {
    const numericCode = /^\d+$/.test(code); // legacy numeric scheme uses '-normal' on base
    const suffixes = numericCode && isBase ? ['-normal', ''] : variantSuffixes;
    for (const nt of numberTokens) {
      for (const suf of suffixes) {
        const stem = `${code}-${nt}${suf}`.toLowerCase();
        for (const ext of exts) {
          const real = dirMap.get(`${stem}.${ext}`);
          if (real) return { file: real, ext };
        }
      }
    }
  }
  return null;
}

function normalizeCard(raw, set) {
  return {
    id: raw.id,
    uniqueId: raw.uniqueId || null,
    name: raw.name ?? '',
    setId: set.slug,
    setCode: set.code,
    setName: set.name,
    cardNumber: raw.cardNumber ?? null,
    variant: raw.variant || 'Normal',
    rarity: raw.rarity ?? null,
    type: raw.type ?? null,
    cost: raw.cost ?? null,
    inkColor: raw.inkColor ?? null,
    inkwell: raw.inkwell ?? null,
    strength: raw.strength ?? null,
    willpower: raw.willpower ?? null,
    lore: raw.lore ?? null,
    cardText: raw.cardText ?? '',
    franchise: raw.franchise || null,
    remoteImageUrl: raw.imageUrl || null,
  };
}

function main() {
  if (!existsSync(DATA_DIR)) {
    console.error(`Legacy data dir not found: ${DATA_DIR}\nSet LEGACY_ROOT to the Inkwell Keeper app dir.`);
    process.exit(1);
  }

  const cards = [];
  const seenIds = new Set();
  const setRows = [];
  const manifest = {};
  let withLocal = 0;
  let withoutLocal = 0;
  let dupes = 0;

  for (const set of SETS) {
    const file = join(DATA_DIR, `${set.slug}.json`);
    if (!existsSync(file)) {
      console.warn(`WARN: missing data file for ${set.slug}`);
      continue;
    }
    const json = JSON.parse(readFileSync(file, 'utf8'));
    const rawCards = Array.isArray(json) ? json : json.cards || [];
    const dirMap = set.images ? loadImageDir(set.slug) : null;
    let setCount = 0;

    for (const raw of rawCards) {
      if (!raw || !raw.id) continue;
      if (seenIds.has(raw.id)) { dupes++; continue; }
      seenIds.add(raw.id);

      const card = normalizeCard(raw, set);
      cards.push(card);
      setCount++;

      const local = resolveLocalImage(raw, set, dirMap);
      if (local) withLocal++; else withoutLocal++;
      manifest[card.id] = {
        remote: card.remoteImageUrl,
        variant: card.variant,
        hasLocal: !!local,
        ...(local ? { localDir: set.slug, localFile: local.file, localExt: local.ext } : {}),
      };
    }

    setRows.push({
      id: set.slug,
      name: set.name,
      code: set.code,
      setNumber: set.setNumber === 99 ? null : set.setNumber,
      releaseOrder: set.release,
      promo: !!set.promo,
      hasLocalImages: !!set.images,
      cardCount: setCount,
      printedTotal: PRINTED_TOTAL[set.slug] ?? null,
    });
  }

  mkdirSync(OUT_DIR, { recursive: true });
  const generatedAt = new Date().toISOString();

  writeFileSync(join(OUT_DIR, 'catalog.json'), JSON.stringify({ generatedAt, count: cards.length, cards }));
  writeFileSync(join(OUT_DIR, 'sets.json'), JSON.stringify({ generatedAt, count: setRows.length, sets: setRows }, null, 2));
  writeFileSync(join(OUT_DIR, 'manifest.json'), JSON.stringify({ generatedAt, count: Object.keys(manifest).length, withLocal, withoutLocal, images: manifest }));

  console.log(`✓ catalog.json   ${cards.length} cards across ${setRows.length} sets (${dupes} dupes skipped)`);
  console.log(`✓ sets.json      ${setRows.length} sets`);
  console.log(`✓ manifest.json  ${withLocal} with local image, ${withoutLocal} remote-only`);
  console.log(`  output: ${OUT_DIR}`);
}

main();
