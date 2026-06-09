import { useMemo, useState } from 'react';
import type { CatalogIndex } from '../catalogIndex.js';
import { normalizeSearchText } from '../text.js';
import { CardThumb } from './CardThumb.js';

interface Props {
  index: CatalogIndex | null;
  onPick: (cardId: string) => void;
}

/** Text search over the catalog — the graceful fallback when recognition is unsure. */
export function ManualSearch({ index, onPick }: Props) {
  const [q, setQ] = useState('');

  const results = useMemo(() => {
    if (!index || q.trim().length < 2) return [];
    const words = normalizeSearchText(q).split(' ').filter(Boolean);
    return index.entries
      .filter((e) => words.every((w) => e.norm.includes(w)))
      .slice(0, 18)
      .map((e) => e.card);
  }, [index, q]);

  return (
    <div className="space-y-3">
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        autoFocus
        placeholder="Search for a card by name…"
        className="w-full rounded-lg bg-ink-800 px-3 py-2 text-white outline-none ring-1 ring-ink-700 focus:ring-ink-500"
      />
      {results.length > 0 && (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
          {results.map((c) => (
            <div key={c.id} className="aspect-[63/88]">
              <CardThumb cardId={c.id} onClick={() => onPick(c.id)} className="h-full w-full" />
            </div>
          ))}
        </div>
      )}
      {index && q.trim().length >= 2 && results.length === 0 && (
        <p className="text-sm text-ink-300/50">No matches.</p>
      )}
    </div>
  );
}
