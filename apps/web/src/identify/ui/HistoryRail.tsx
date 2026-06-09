import type { IdentifyResult } from '@inklink/shared';
import { CardThumb } from './CardThumb.js';

interface Props {
  history: IdentifyResult[];
  onPick: (cardId: string) => void;
}

/** SpellTable-style rail of recently identified cards; click to re-open. */
export function HistoryRail({ history, onPick }: Props) {
  if (history.length === 0) return null;
  return (
    <div className="flex items-center gap-2 border-t border-ink-800 px-3 py-2">
      <span className="shrink-0 text-xs text-ink-300/50">Recent:</span>
      <div className="flex gap-2 overflow-x-auto">
        {history.map((h) => (
          <div key={h.cardId} className="aspect-[63/88] h-14">
            <CardThumb cardId={h.cardId} onClick={() => onPick(h.cardId)} className="h-full w-full" />
          </div>
        ))}
      </div>
    </div>
  );
}
