import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { cards, sets, imageManifest } from '@inklink/card-data';
import { HASH_INPUT } from '@inklink/phash';
import { buildCatalogIndex } from './catalogIndex.js';
import { extractCardNames, parseCardNumber } from './text.js';
import { matchByName, matchByNumber } from './match.js';
import { fuse } from './fuse.js';

const index = buildCatalogIndex(cards, sets);
const LEGACY = process.env.LEGACY_ROOT || '/Users/brevin/Developer/Inkwell Keeper/Inkwell Keeper';
const tfc1 = cards.find((c) => c.setId === 'the_first_chapter' && c.cardNumber === 1)!;
const [tfcMain, tfcSub] = tfc1.name.split(' - ') as [string, string];

describe('text heuristics', () => {
  it('extractCardNames builds MAIN - Sub queries', () => {
    const q = extractCardNames(['ARIEL', 'On Human Legs', '+1 © while here']);
    expect(q[0]).toBe('ARIEL - On Human Legs');
  });
  it('parseCardNumber reads full and simple collector lines', () => {
    expect(parseCardNumber(['47/204 · EN · 1'])).toEqual({ cardNumber: 47, setTotal: 204, setToken: '1' });
    expect(parseCardNumber(['207/204'])).toMatchObject({ cardNumber: 207, setTotal: 204 });
    expect(parseCardNumber(['no numbers here'])).toBeNull();
  });
});

describe('matchByNumber', () => {
  it('resolves a card by set number + collector number', () => {
    const m = matchByNumber(index, [`${tfc1.cardNumber}/204 · EN · 1`]);
    expect(m?.card.setId).toBe('the_first_chapter');
    expect(m?.card.cardNumber).toBe(1);
    expect(m?.confidence).toBeGreaterThan(0.9);
  });
  it('falls back to printed total when unambiguous, lower confidence', () => {
    // set 11 (winterspell) printedTotal 184 is unique within ±2
    const m = matchByNumber(index, ['5/184']);
    expect(m?.card.setId).toBe('winterspell');
    expect(m?.confidence).toBeLessThan(0.9);
  });
});

describe('matchByName', () => {
  it('finds a card from its OCR-cased name', () => {
    const m = matchByName(index, [tfcMain.toUpperCase(), tfcSub]);
    expect(m?.card.id).toBe(tfc1.id);
    expect(m?.confidence).toBeGreaterThan(0.9);
  });
});

describe('fuse', () => {
  it('combines number + name into a high-confidence result with agreement boost', () => {
    const r = fuse(index, { ocrLines: [`1/204 · EN · 1`, tfcMain.toUpperCase(), tfcSub] });
    expect(r?.cardId).toBe(tfc1.id);
    expect(r?.source).toBe('number');
    expect(r?.confidence).toBeGreaterThan(0.95);
    expect(r?.imageUrl).toBeTruthy();
  });

  it('accepts a clear strong ORB winner', () => {
    const other = cards.find((c) => c.id !== tfc1.id)!;
    const r = fuse(index, {
      ocrLines: [],
      orb: [{ cardId: tfc1.id, good: 40 }, { cardId: other.id, good: 8 }],
    });
    expect(r?.cardId).toBe(tfc1.id);
    expect(r?.source).toBe('orb');
    expect(r?.confidence).toBeGreaterThan(0.8);
  });

  it('a parsed collector number beats a weak ORB match (card missing from the index)', () => {
    // A card with no ORB descriptors: ORB's best is always some wrong card, at noise-level counts.
    const win = matchByNumber(index, ['5/184'])!.card;
    const r = fuse(index, {
      ocrLines: ['5/184'],
      orb: [{ cardId: tfc1.id, good: 9 }],
      forgiving: true,
    });
    expect(r?.cardId).toBe(win.id);
    expect(r?.source).toBe('number');
    expect(r?.alternates.some((a) => a.cardId === tfc1.id)).toBe(true);
  });

  it('near-tie ORB surfaces a modest match with alternates instead of abstaining', () => {
    const other = cards.find((c) => c.id !== tfc1.id)!;
    const r = fuse(index, {
      ocrLines: [],
      orb: [{ cardId: tfc1.id, good: 60 }, { cardId: other.id, good: 55 }],
    });
    expect(r?.cardId).toBe(tfc1.id);
    expect(r?.confidence).toBeLessThan(0.85);
    expect(r?.alternates[0]?.cardId).toBe(other.id);
  });

  it('strong ORB vs a disagreeing number: capped confidence, number card leads alternates', () => {
    const win = matchByNumber(index, ['5/184'])!.card;
    const other = cards.find((c) => c.id !== tfc1.id && c.id !== win.id)!;
    const r = fuse(index, {
      ocrLines: ['5/184'],
      orb: [{ cardId: tfc1.id, good: 60 }, { cardId: other.id, good: 10 }],
    });
    expect(r?.cardId).toBe(tfc1.id);
    expect(r?.confidence).toBeLessThanOrEqual(0.7);
    expect(r?.alternates[0]?.cardId).toBe(win.id);
  });

  it('reprints with the same art do not lower confidence, and the number picks the printing', () => {
    const byName = new Map<string, typeof cards>();
    for (const c of cards) if (c.cardNumber && c.variant === 'Normal') byName.set(c.name, [...(byName.get(c.name) ?? []), c]);
    const inMain = (c: (typeof cards)[number]) => index.setById.get(c.setId)?.setNumber != null;
    const [a, b] = [...byName.values()].map((v) => v.filter(inMain)).find((v) => v.length > 1)!;
    const other = cards.find((c) => c.name !== a!.name)!;
    const orb = [{ cardId: a!.id, good: 30 }, { cardId: b!.id, good: 28 }, { cardId: other.id, good: 6 }];
    const plain = fuse(index, { ocrLines: [], orb });
    expect(plain?.cardId).toBe(a!.id);
    expect(plain?.confidence).toBeGreaterThan(0.85);
    const line = `${b!.cardNumber}/204 · EN · ${index.setById.get(b!.setId)!.setNumber}`;
    expect(fuse(index, { ocrLines: [line], orb })?.cardId).toBe(b!.id);
  });

  it('sub-threshold ORB noise alone abstains to manual search', () => {
    const r = fuse(index, { ocrLines: [], orb: [{ cardId: tfc1.id, good: 6 }] });
    expect(r).toBeNull();
  });

  it('identifies from pHash alone (no OCR) for several real cards', async () => {
    // Mirror tools/build-hash-index.ts exactly: resize the COLOR image, then Rec.601 luma — same
    // path as the runtime canvas. (sharp .grayscale() is Rec.709 and would mismatch the index.)
    async function gray32(path: string): Promise<Uint8Array> {
      const { data } = await sharp(path)
        .resize(HASH_INPUT, HASH_INPUT, { fit: 'fill', kernel: 'cubic' })
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const gray = new Uint8Array(HASH_INPUT * HASH_INPUT);
      for (let i = 0, p = 0; i < gray.length; i++, p += 3) {
        gray[i] = (0.299 * data[p]! + 0.587 * data[p + 1]! + 0.114 * data[p + 2]!) | 0;
      }
      return gray;
    }
    const probes = ['the_first_chapter', 'azurite_sea', 'fabled', 'reign_of_jafar'];
    let tested = 0;
    let hits = 0;
    for (const slug of probes) {
      // Pick the first card in the set whose local image actually exists on disk (the manifest
      // can reference files absent from this machine's legacy cache).
      const card = cards.find((c) => {
        const m = imageManifest[c.id];
        return (
          c.setId === slug &&
          c.variant === 'Normal' &&
          m?.hasLocal &&
          existsSync(join(LEGACY, 'Resources/CardImages', m.localDir!, m.localFile!))
        );
      });
      if (!card) continue;
      const m = imageManifest[card.id]!;
      const gray = await gray32(join(LEGACY, 'Resources/CardImages', m.localDir!, m.localFile!));
      const r = fuse(index, { ocrLines: [], gray });
      tested++;
      if (r?.cardId === card.id) hits++;
    }
    expect(tested).toBeGreaterThan(0);
    expect(hits).toBe(tested);
  });
});
