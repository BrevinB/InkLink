import { useEffect, useState } from 'react';
import { cardById, imageUrl } from '@inklink/card-data';
import type { UseIdentify } from '../useIdentify.js';
import { CardThumb } from './CardThumb.js';
import { ManualSearch } from './ManualSearch.js';

const SOURCE_LABEL: Record<string, string> = {
  number: 'matched by card number',
  orb: 'matched by image',
  phash: 'matched by image',
  name: 'matched by name',
  manual: 'you picked this',
};

/** The pop-up shown after clicking a card in a feed: high-res image + alternates, or a manual
 *  search fallback when recognition is unsure. */
export function CardModal({ id }: { id: UseIdentify }) {
  const { status, result, error, index, isOpen, clear, selectAlternate, manualSelect } = id;
  const [imgError, setImgError] = useState(false);

  useEffect(() => setImgError(false), [result?.cardId]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') clear();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, clear]);

  if (!isOpen) return null;

  const card = result ? cardById(result.cardId) : undefined;
  const lowConfidence = result && result.confidence < 0.8;

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-ink-950/80 p-4 backdrop-blur-sm"
      onClick={clear}
    >
      <div
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-ink-900 p-5 ring-1 ring-ink-700/60"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-white">
            {status === 'working' || status === 'loading' ? 'Reading the card…' : result ? card?.name : 'Card not recognized'}
          </h2>
          <button onClick={clear} className="rounded-md px-2 py-1 text-ink-300/60 hover:bg-ink-800 hover:text-white">
            ✕
          </button>
        </div>

        {(status === 'loading' || status === 'working') && (
          <div className="grid h-64 place-items-center text-ink-300/60">
            <div className="animate-pulse">
              {status === 'loading' ? 'Loading recognition…' : 'Identifying card under your click…'}
            </div>
          </div>
        )}

        {status === 'done' && result && (
          <div className="space-y-3">
            {imgError ? (
              <div className="mx-auto grid h-64 place-items-center rounded-xl bg-ink-800 px-4 text-center text-ink-300/60">
                Image unavailable — {result.name}
              </div>
            ) : (
              <img
                src={imageUrl(result.cardId) ?? ''}
                alt={result.name}
                onError={() => setImgError(true)}
                className="mx-auto max-h-[60vh] rounded-xl"
              />
            )}
            <div className="flex items-center justify-between text-sm">
              <span className="text-ink-300/60">{SOURCE_LABEL[result.source ?? 'phash']}</span>
              <span className={lowConfidence ? 'text-amber-400' : 'text-emerald-400'}>
                {Math.round(result.confidence * 100)}% sure
              </span>
            </div>

            {result.alternates.length > 0 && (
              <div>
                <p className="mb-1 text-sm text-ink-300/70">{lowConfidence ? 'Did you mean…' : 'Other possibilities'}</p>
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {result.alternates.map((a) => (
                    <div key={a.cardId} className="aspect-[63/88] w-20">
                      <CardThumb
                        cardId={a.cardId}
                        onClick={() => selectAlternate(a.cardId)}
                        label={`${Math.round(a.confidence * 100)}%`}
                        className="h-full w-full"
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}

            <details className="text-sm text-ink-300/50">
              <summary className="cursor-pointer">Not right? Search manually</summary>
              <div className="mt-2">
                <ManualSearch index={index} onPick={manualSelect} />
              </div>
            </details>
          </div>
        )}

        {status === 'failed' && (
          <div className="space-y-3">
            <p className="text-ink-300/70">
              Couldn't read that card{error ? ` (${error})` : ''} — try clicking again, or search:
            </p>
            <ManualSearch index={index} onPick={manualSelect} />
          </div>
        )}
      </div>
    </div>
  );
}
