import { useEffect, useState } from 'react';
import { cardById, imageUrl } from '@inklink/card-data';
import type { UseIdentify } from '../useIdentify.js';
import { CardThumb } from './CardThumb.js';
import { ManualSearch } from './ManualSearch.js';

const SOURCE_LABEL: Record<string, string> = {
  number: 'by card number',
  orb: 'by image',
  phash: 'by image',
  name: 'by name',
  manual: 'you picked this',
};

/** Non-blocking card view: the identified card lives in a side panel with NO backdrop, so both
 *  video feeds stay fully visible — you read a card without leaving the game. */
export function CardPeek({ id, pinned, onTogglePin }: { id: UseIdentify; pinned: boolean; onTogglePin: () => void }) {
  const { status, result, error, index, selectAlternate, manualSelect, clear } = id;
  const [imgError, setImgError] = useState(false);
  const [showSearch, setShowSearch] = useState(false);

  useEffect(() => {
    setImgError(false);
    setShowSearch(false);
  }, [result?.cardId]);

  const card = result ? cardById(result.cardId) : undefined;
  const busy = status === 'loading' || status === 'working';
  const lowConfidence = result && result.confidence < 0.8;

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-ink-800 px-3 py-2">
        <span className="text-sm font-semibold text-white">
          {busy ? 'Reading the card…' : result ? card?.name : status === 'failed' ? 'Not recognized' : 'Card'}
        </span>
        <div className="flex items-center gap-1">
          {result && status === 'done' && (
            <button
              onClick={onTogglePin}
              title={pinned ? 'Unpin' : 'Pin so it stays here'}
              className={`rounded-md px-2 py-1 text-sm ${pinned ? 'text-lore' : 'text-ink-300/50 hover:text-white'}`}
            >
              {pinned ? '★' : '☆'}
            </button>
          )}
          {(result || status === 'failed') && (
            <button onClick={clear} title="Dismiss" className="rounded-md px-2 py-1 text-ink-300/50 hover:bg-ink-800 hover:text-white">
              ✕
            </button>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {busy && (
          <div className="grid h-48 place-items-center text-center text-ink-300/60">
            <div className="animate-pulse text-sm">
              {status === 'loading' ? 'Loading recognition…' : 'Identifying — keep watching the game, the card will appear here.'}
            </div>
          </div>
        )}

        {status === 'done' && result && (
          <div className="space-y-3">
            {imgError ? (
              <div className="mx-auto grid aspect-[63/88] w-full max-w-[16rem] place-items-center rounded-xl bg-ink-800 px-4 text-center text-ink-300/60">
                Image unavailable — {result.name}
              </div>
            ) : (
              <img
                src={imageUrl(result.cardId) ?? ''}
                alt={result.name}
                onError={() => setImgError(true)}
                className="mx-auto w-full max-w-[16rem] rounded-xl"
              />
            )}
            <div className="flex items-center justify-between text-sm">
              <span className="text-ink-300/60">matched {SOURCE_LABEL[result.source ?? 'orb']}</span>
              <span className={lowConfidence ? 'text-amber-400' : 'text-emerald-400'}>
                {Math.round(result.confidence * 100)}% sure
              </span>
            </div>

            {result.alternates.length > 0 && (
              <div>
                <p className="mb-1 text-sm text-ink-300/70">{lowConfidence ? 'Did you mean…' : 'Other possibilities'}</p>
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {result.alternates.map((a) => (
                    <div key={a.cardId} className="aspect-[63/88] w-16 shrink-0">
                      <CardThumb cardId={a.cardId} onClick={() => selectAlternate(a.cardId)} label={`${Math.round(a.confidence * 100)}%`} className="h-full w-full" />
                    </div>
                  ))}
                </div>
              </div>
            )}

            <button onClick={() => setShowSearch((v) => !v)} className="text-xs text-ink-300/50 hover:text-ink-300">
              Not right? Search manually
            </button>
            {showSearch && <ManualSearch index={index} onPick={manualSelect} />}
          </div>
        )}

        {status === 'failed' && (
          <div className="space-y-3">
            <p className="text-sm text-ink-300/70">
              Couldn't read that card{error ? ` (${error})` : ''} — click again, drag a box around it, or search:
            </p>
            <ManualSearch index={index} onPick={manualSelect} />
          </div>
        )}

        {status === 'idle' && !result && (
          <div className="grid h-32 place-items-center px-4 text-center text-sm text-ink-300/40">
            Click a card in a feed to identify it — it'll show here without covering the game.
          </div>
        )}
      </div>
    </div>
  );
}
