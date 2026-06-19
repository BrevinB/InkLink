import type { IdentifyResult } from '@inklink/shared';
import { CardThumb } from './CardThumb.js';

interface Props {
  history: IdentifyResult[];
  pinned: IdentifyResult[];
  onPick: (cardId: string) => void;
  onTogglePin: (cardId: string) => void;
}

function RailCard({
  card,
  isPinned,
  onPick,
  onTogglePin,
}: {
  card: IdentifyResult;
  isPinned: boolean;
  onPick: (cardId: string) => void;
  onTogglePin: (cardId: string) => void;
}) {
  return (
    <div className="group relative aspect-[63/88] h-16 shrink-0">
      <CardThumb cardId={card.cardId} onClick={() => onPick(card.cardId)} className="h-full w-full" />
      <button
        onClick={(e) => {
          e.stopPropagation();
          onTogglePin(card.cardId);
        }}
        title={isPinned ? 'Unpin' : 'Pin'}
        className={`absolute right-0 top-0 rounded-bl-md px-1 text-xs ${
          isPinned ? 'bg-ink-950/70 text-lore' : 'bg-ink-950/70 text-ink-300/60 opacity-0 transition group-hover:opacity-100 hover:text-white'
        }`}
      >
        {isPinned ? '★' : '☆'}
      </button>
    </div>
  );
}

/** A persistent rail of pinned cards (kept around — active location, key threat) followed by the
 *  most recently identified cards. Click any to re-open it in the peek panel; star to pin/unpin. */
export function HistoryRail({ history, pinned, onPick, onTogglePin }: Props) {
  const pinnedIds = new Set(pinned.map((p) => p.cardId));
  const recent = history.filter((h) => !pinnedIds.has(h.cardId));
  if (pinned.length === 0 && recent.length === 0) return null;
  return (
    <div className="flex items-center gap-3 border-t border-ink-800 px-3 py-2">
      {pinned.length > 0 && (
        <div className="flex items-center gap-2">
          <span className="shrink-0 text-xs text-lore/70">Pinned</span>
          <div className="flex gap-2">
            {pinned.map((p) => (
              <RailCard key={p.cardId} card={p} isPinned onPick={onPick} onTogglePin={onTogglePin} />
            ))}
          </div>
        </div>
      )}
      {recent.length > 0 && (
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 text-xs text-ink-300/50">Recent</span>
          <div className="flex gap-2 overflow-x-auto">
            {recent.map((h) => (
              <RailCard key={h.cardId} card={h} isPinned={false} onPick={onPick} onTogglePin={onTogglePin} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
