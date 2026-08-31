import { useEffect, useMemo, useState } from 'react';
import type { RoomLayout } from '@inklink/shared';
import type { ParticipantInfo } from '../lib/useLiveKitRoom.js';
import { ParticipantTile } from './ParticipantTile.js';

export interface Seat {
  info: ParticipantInfo;
  name: string;
  lore: number | undefined;
}

interface Props {
  seats: Seat[];
  layout: RoomLayout;
  activePlayerId: string;
  onIdentify?: (video: HTMLVideoElement, clientX: number, clientY: number) => void;
  onIdentifyRegion?: (
    video: HTMLVideoElement,
    c0x: number,
    c0y: number,
    c1x: number,
    c1y: number,
  ) => void;
  onPrepareIdentify?: () => void;
  busy?: boolean;
}

const GRID_COLS: Record<number, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-1 sm:grid-cols-2',
  3: 'grid-cols-1 sm:grid-cols-2',
  4: 'grid-cols-1 sm:grid-cols-2',
};

export function VideoGrid({
  seats,
  layout,
  activePlayerId,
  onIdentify,
  onIdentifyRegion,
  onPrepareIdentify,
  busy,
}: Props) {
  const [focusId, setFocusId] = useState<string>(activePlayerId);

  // Keep the focused seat valid: prefer an explicit pick, else the active-turn player, else first.
  useEffect(() => {
    const ids = new Set(seats.map((s) => s.info.identity));
    if (!ids.has(focusId)) {
      setFocusId(ids.has(activePlayerId) ? activePlayerId : (seats[0]?.info.identity ?? ''));
    }
  }, [seats, activePlayerId, focusId]);

  const focused = useMemo(
    () => seats.find((s) => s.info.identity === focusId) ?? seats[0],
    [seats, focusId],
  );

  if (seats.length === 0) {
    return (
      <div className="grid h-full place-items-center text-ink-300/50">
        Waiting for players to join…
      </div>
    );
  }

  if (layout === 'grid') {
    const cols = GRID_COLS[Math.min(seats.length, 4)] ?? 'grid-cols-2';
    return (
      <div className={`grid h-full gap-3 ${cols}`}>
        {seats.map((s) => (
          <ParticipantTile
            key={s.info.identity}
            info={s.info}
            displayName={s.name}
            isActiveTurn={s.info.identity === activePlayerId}
            lore={s.lore}
            onIdentify={onIdentify}
            onIdentifyRegion={onIdentifyRegion}
            onPrepareIdentify={onPrepareIdentify}
            busy={busy}
          />
        ))}
      </div>
    );
  }

  // focus layout: one large feed + a thumbnail strip of the rest.
  const others = seats.filter((s) => s.info.identity !== focused?.info.identity);
  return (
    <div className="flex h-full flex-col gap-3">
      <div className="min-h-0 flex-1">
        {focused && (
          <ParticipantTile
            info={focused.info}
            displayName={focused.name}
            isActiveTurn={focused.info.identity === activePlayerId}
            lore={focused.lore}
            onIdentify={onIdentify}
            onIdentifyRegion={onIdentifyRegion}
            onPrepareIdentify={onPrepareIdentify}
            busy={busy}
          />
        )}
      </div>
      {others.length > 0 && (
        <div className="flex h-28 shrink-0 gap-3 sm:h-32">
          {others.map((s) => (
            <div key={s.info.identity} className="aspect-video h-full">
              <ParticipantTile
                info={s.info}
                displayName={s.name}
                isActiveTurn={s.info.identity === activePlayerId}
                lore={s.lore}
                onClick={() => setFocusId(s.info.identity)}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
