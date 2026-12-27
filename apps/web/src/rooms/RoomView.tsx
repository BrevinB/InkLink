import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { PlayerSlot, RoomLayout } from '@inklink/shared';
import { Disclaimer } from '../components/Disclaimer.js';
import { getIdentity, getStoredName, setStoredName } from '../lib/identity.js';
import { useMedia } from '../lib/useMedia.js';
import { useRoomState } from '../lib/useRoomState.js';
import { JoinForm } from './JoinForm.js';
import { VideoGrid, type Seat } from './VideoGrid.js';
import { useIdentify } from '../identify/useIdentify.js';
import { CardPeek } from '../identify/ui/CardPeek.js';
import { HistoryRail } from '../identify/ui/HistoryRail.js';
import { GameAidsPanel } from '../gameaids/GameAidsPanel.js';
import { SetupHelper, SETUP_SEEN_KEY } from './SetupHelper.js';

const NO_PLAYERS: PlayerSlot[] = [];

// Where the "Feedback" link points. Override with VITE_FEEDBACK_URL (a Google Form is friendlier
// for non-dev testers than GitHub issues, which needs an account).
const FEEDBACK_URL =
  import.meta.env.VITE_FEEDBACK_URL ?? 'https://github.com/BrevinB/InkLink/issues';

export function RoomView() {
  const { roomId = '' } = useParams();
  const navigate = useNavigate();
  const identity = useMemo(() => getIdentity(), []);

  const [name, setName] = useState(getStoredName());
  const [joined, setJoined] = useState(false);
  const [deviceId, setDeviceId] = useState<string | undefined>();
  const [showCounters, setShowCounters] = useState(true);
  const [showSetup, setShowSetup] = useState(() => localStorage.getItem(SETUP_SEEN_KEY) !== '1');

  function closeSetup() {
    localStorage.setItem(SETUP_SEEN_KEY, '1');
    setShowSetup(false);
  }

  const conn = joined ? { roomId, identity, name } : null;
  const { roomState, connected, admissionTicket, fatalError, send } = useRoomState(conn);
  const players = roomState?.players ?? NO_PLAYERS;
  // The ticket only arrives once the server has admitted us, so video can't start before that. A
  // fatal rejection (room full) ends it: don't keep the camera on behind the error screen.
  const { participants, status, error, cameraError, micEnabled, toggleMic, reconnect } = useMedia(
    joined && !fatalError ? { roomId, identity, name, deviceId } : null,
    admissionTicket,
    players,
  );
  const identifier = useIdentify();

  async function handleJoin(playerName: string, deviceId: string | undefined) {
    setStoredName(playerName);
    setName(playerName);
    setDeviceId(deviceId);
    setJoined(true);
  }

  if (!joined) {
    return (
      <div className="flex h-full flex-col">
        <div className="min-h-0 flex-1">
          <JoinForm roomId={roomId} defaultName={name} onJoin={handleJoin} />
        </div>
        <Disclaimer />
      </div>
    );
  }

  const seats: Seat[] = participants.map((info) => {
    const p = players.find((pl) => pl.id === info.identity);
    return { info, name: p?.name ?? info.name, lore: p?.lore };
  });
  const activePlayerId = roomState?.turn.activePlayerId ?? '';
  const layout: RoomLayout = roomState?.layout ?? 'grid';

  function setLayout(next: RoomLayout) {
    send({ type: 'setLayout', layout: next });
  }
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
    } catch {
      /* clipboard may be blocked; ignore */
    }
  }

  // MediaClient retries by itself; this is after it gives up.
  const videoDown = status === 'disconnected';

  if (fatalError) {
    return (
      <div className="flex h-full flex-col">
        <div className="grid min-h-0 flex-1 place-items-center px-6 text-center">
          <div className="max-w-md space-y-3">
            <p className="text-red-400">Couldn't join this room.</p>
            <p className="text-sm text-ink-300/60">{fatalError}</p>
            <button
              onClick={() => navigate('/')}
              className="rounded-md bg-ink-800 px-4 py-2 text-sm text-ink-300 ring-1 ring-ink-700 hover:bg-ink-700"
            >
              Back to home
            </button>
          </div>
        </div>
        <Disclaimer />
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center gap-2 border-b border-ink-800 px-3 py-2">
        <span className="font-semibold text-white">InkLink</span>
        <button
          onClick={copyLink}
          className="rounded-md bg-ink-800 px-2.5 py-1 font-mono text-sm text-ink-300 ring-1 ring-ink-700 hover:bg-ink-700"
          title="Copy invite link"
        >
          {roomId} · copy link
        </button>

        <span className="ml-2 text-xs text-ink-300/50">
          {status}
          {error ? ` · ${error}` : ''}
          {cameraError ? ` · camera: ${cameraError}` : ''}
          {!connected && (
            <span className="text-amber-400/80"> · counters syncing…</span>
          )}
        </span>

        <div className="ml-auto flex items-center gap-2">
          <div className="flex overflow-hidden rounded-md ring-1 ring-ink-700">
            {(['grid', 'focus'] as const).map((l) => (
              <button
                key={l}
                onClick={() => setLayout(l)}
                className={`px-3 py-1 text-sm capitalize ${
                  layout === l ? 'bg-ink-500 text-white' : 'bg-ink-800 text-ink-300/70 hover:bg-ink-700'
                }`}
              >
                {l}
              </button>
            ))}
          </div>
          <button
            onClick={toggleMic}
            className={`rounded-md px-3 py-1 text-sm ring-1 ring-ink-700 ${
              micEnabled ? 'bg-ink-500 text-white' : 'bg-ink-800 text-ink-300/70 hover:bg-ink-700'
            }`}
          >
            {micEnabled ? 'Mic on' : 'Mic off'}
          </button>
          <button
            onClick={() => setShowCounters((v) => !v)}
            className={`rounded-md px-3 py-1 text-sm ring-1 ring-ink-700 ${
              showCounters ? 'bg-ink-500 text-white' : 'bg-ink-800 text-ink-300/70 hover:bg-ink-700'
            }`}
          >
            Counters
          </button>
          <button
            onClick={() => setShowSetup(true)}
            title="Camera setup tips"
            className="rounded-md bg-ink-800 px-3 py-1 text-sm text-ink-300/70 ring-1 ring-ink-700 hover:bg-ink-700"
          >
            Tips
          </button>
          <a
            href={FEEDBACK_URL}
            target="_blank"
            rel="noreferrer"
            title="Report a bug or share feedback"
            className="rounded-md bg-ink-800 px-3 py-1 text-sm text-ink-300/70 ring-1 ring-ink-700 hover:bg-ink-700"
          >
            Feedback
          </a>
          <button
            onClick={() => navigate('/')}
            className="rounded-md bg-red-900/60 px-3 py-1 text-sm text-red-200 ring-1 ring-red-800/60 hover:bg-red-900"
          >
            Leave
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <main className="min-h-0 flex-1 p-3">
        {videoDown ? (
          <div className="grid h-full place-items-center px-6 text-center">
            <div className="max-w-md space-y-3">
              <p className="text-red-400">Couldn't connect to the video server.</p>
              {error && <p className="text-sm text-ink-300/60">{error}</p>}
              <button
                onClick={reconnect}
                className="rounded-md bg-ink-500 px-4 py-2 text-sm text-white hover:bg-ink-500/80"
              >
                Reconnect
              </button>
            </div>
          </div>
        ) : !roomState ? (
          <div className="grid h-full place-items-center text-ink-300/50">Connecting to the table…</div>
        ) : (
          <VideoGrid
            seats={seats}
            layout={layout}
            activePlayerId={activePlayerId}
            onIdentify={(video, x, y) => identifier.identify(video, x, y)}
            onIdentifyRegion={(video, x0, y0, x1, y1) =>
              identifier.identifyRegion(video, x0, y0, x1, y1)
            }
            onPrepareIdentify={identifier.prepare}
            busy={identifier.status === 'working' || identifier.status === 'loading'}
          />
        )}
      </main>

        {/* Right column: the card peek (non-blocking — feeds stay visible) over the optional counters. */}
        <aside className="flex max-h-[55vh] shrink-0 flex-col overflow-hidden border-t border-ink-800 md:max-h-none md:w-80 md:border-l md:border-t-0">
          <div className="min-h-0 flex-1">
            <CardPeek
              id={identifier}
              pinned={identifier.pinned.some((p) => p.cardId === identifier.result?.cardId)}
              onTogglePin={() => identifier.result && identifier.togglePin(identifier.result.cardId)}
            />
          </div>
          {showCounters && roomState && (
            <div className="shrink-0 overflow-y-auto border-t border-ink-800" style={{ maxHeight: '45%' }}>
              <GameAidsPanel roomState={roomState} send={send} localIdentity={identity} />
            </div>
          )}
        </aside>
      </div>

      <HistoryRail
        history={identifier.history}
        pinned={identifier.pinned}
        onPick={identifier.manualSelect}
        onTogglePin={identifier.togglePin}
      />
      <SetupHelper open={showSetup} onClose={closeSetup} />
      <Disclaimer />
    </div>
  );
}
