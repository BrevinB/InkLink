import { describe, it, expect } from 'vitest';
import { cards, sets, imageManifest, cardById, imageUrl, stats } from './index.js';

describe('catalog', () => {
  it('has cards across every released set', () => {
    expect(cards.length).toBeGreaterThan(3500);
    expect(sets).toHaveLength(28);
    expect(sets.every((s) => s.cardCount > 0)).toBe(true);
    expect(sets.find((s) => s.setNumber === 14)?.id).toBe('hyperia_city');
  });

  it('has unique ids and a manifest entry per card', () => {
    expect(new Set(cards.map((c) => c.id)).size).toBe(cards.length);
    expect(Object.keys(imageManifest)).toHaveLength(cards.length);
  });

  it('uses canonical set codes (not the wrong sets.json ones)', () => {
    expect(cards.find((c) => c.setId === 'ursulas_return')?.setCode).toBe('TUR');
    expect(cards.find((c) => c.setId === 'archazias_island')?.setCode).toBe('ARI');
  });

  it('set cardCounts sum to the catalog size', () => {
    expect(sets.reduce((n, s) => n + s.cardCount, 0)).toBe(cards.length);
  });
});

describe('lookups', () => {
  const sample = cards.find((c) => c.setId === 'the_first_chapter' && c.cardNumber === 1)!;

  it('cardById round-trips', () => {
    expect(cardById(sample.id)?.name).toBe(sample.name);
    expect(cardById('nope')).toBeUndefined();
  });

  it('imageUrl defaults to the remote Lorcast URL', () => {
    const url = imageUrl(sample.id);
    expect(url).toContain('lorcast.io');
  });

  it('imageUrl prefer:local returns a bundled path for a local card', () => {
    const entry = imageManifest[sample.id]!;
    expect(entry.hasLocal).toBe(true);
    expect(imageUrl(sample.id, { prefer: 'local' })).toBe(
      `/cards/${entry.localDir}/${entry.localFile}`,
    );
  });

  it('imageUrl prefer:local falls back to remote when no local image', () => {
    const remoteOnly = cards.find((c) => !imageManifest[c.id]!.hasLocal && c.remoteImageUrl)!;
    expect(imageUrl(remoteOnly.id, { prefer: 'local' })).toBe(remoteOnly.remoteImageUrl);
  });

  it('stats are consistent', () => {
    expect(stats.cards).toBe(cards.length);
    expect(stats.withLocalImage).toBeGreaterThan(2000);
  });
});
