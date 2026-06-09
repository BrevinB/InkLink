import { type ClientMessage, type RoomState, LORE_TO_WIN } from '@inklink/shared';
import { Stepper } from './Stepper.js';
import { TurnClock } from './TurnClock.js';

interface Props {
  roomState: RoomState;
  send: (msg: ClientMessage) => void;
  localIdentity: string;
}

/** Synced lore / ink / turn trackers — the stuff players otherwise track on paper. All edits go
 *  through the server (last-write-wins; counters use deltas so rapid clicks don't race). */
export function GameAidsPanel({ roomState, send, localIdentity }: Props) {
  const { players, turn } = roomState;
  const active = players.find((p) => p.id === turn.activePlayerId);
  const winner = players.find((p) => p.lore >= LORE_TO_WIN);

  function reset() {
    if (confirm('Reset lore, ink, and turn for a new game?')) send({ type: 'resetGame' });
  }

  return (
    <div className="flex h-full flex-col gap-3 overflow-y-auto p-3">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold text-white">Game</h2>
        <button
          onClick={reset}
          className="rounded-md bg-ink-800 px-2 py-1 text-xs text-ink-300/80 ring-1 ring-ink-700 hover:bg-ink-700"
        >
          New game
        </button>
      </div>

      {winner && (
        <div className="rounded-lg bg-lore/15 px-3 py-2 text-center text-sm font-semibold text-lore ring-1 ring-lore/40">
          🏆 {winner.name} reached {LORE_TO_WIN} lore!
        </div>
      )}

      <div className="rounded-lg bg-ink-800/60 px-3 py-2 ring-1 ring-ink-700/60">
        <div className="flex items-center justify-between text-sm">
          <span className="text-ink-300/70">Turn {turn.turnNumber}</span>
          <TurnClock turnNumber={turn.turnNumber} />
        </div>
        <div className="mt-1 flex items-center justify-between">
          <span className="truncate text-white">
            <span className="mr-1.5 inline-block h-2 w-2 rounded-full bg-lore align-middle" />
            {active ? active.name : '—'}
          </span>
          <button
            onClick={() => send({ type: 'nextTurn' })}
            className="rounded-md bg-ink-500 px-2.5 py-1 text-sm text-white hover:bg-ink-500/80"
          >
            End turn →
          </button>
        </div>
      </div>

      <div className="space-y-2">
        {players.map((p) => (
          <div
            key={p.id}
            className={`rounded-lg bg-ink-800/40 p-3 ring-1 ${
              p.id === turn.activePlayerId ? 'ring-lore/50' : 'ring-ink-700/50'
            }`}
          >
            <div className="mb-2 flex items-center gap-2">
              <span className="truncate font-medium text-white">{p.name}</span>
              {p.id === localIdentity && <span className="text-xs text-ink-300/50">(you)</span>}
            </div>
            <div className="space-y-2">
              <Stepper
                label="Lore"
                value={p.lore}
                highlight={p.lore >= LORE_TO_WIN}
                onAdjust={(d) => send({ type: 'adjustLore', playerId: p.id, delta: d })}
              />
              <Stepper
                label="Ink"
                value={p.inkAvailable}
                accent="text-ink-300"
                onAdjust={(d) => send({ type: 'adjustInk', playerId: p.id, delta: d })}
              />
            </div>
          </div>
        ))}
        {players.length === 0 && <p className="text-sm text-ink-300/50">No players yet.</p>}
      </div>
    </div>
  );
}
