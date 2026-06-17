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
