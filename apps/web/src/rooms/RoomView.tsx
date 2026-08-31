import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ConnectionState } from 'livekit-client';
import type { RoomLayout } from '@inklink/shared';
import { Disclaimer } from '../components/Disclaimer.js';
import { getToken } from '../lib/api.js';
import { getIdentity, getStoredName, setStoredName } from '../lib/identity.js';
import { type LiveKitConnectOptions, useLiveKitRoom } from '../lib/useLiveKitRoom.js';
import { useRoomState } from '../lib/useRoomState.js';
import { JoinForm } from './JoinForm.js';
import { VideoGrid, type Seat } from './VideoGrid.js';
import { useIdentify } from '../identify/useIdentify.js';
import { CardPeek } from '../identify/ui/CardPeek.js';
import { HistoryRail } from '../identify/ui/HistoryRail.js';
import { GameAidsPanel } from '../gameaids/GameAidsPanel.js';
import { SetupHelper, SETUP_SEEN_KEY } from './SetupHelper.js';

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
  const [lk, setLk] = useState<LiveKitConnectOptions | null>(null);
  const [deviceId, setDeviceId] = useState<string | undefined>();
  const [videoAuthError, setVideoAuthError] = useState<string | null>(null);
  const [showCounters, setShowCounters] = useState(true);
  const [showSetup, setShowSetup] = useState(() => localStorage.getItem(SETUP_SEEN_KEY) !== '1');

  function closeSetup() {
    localStorage.setItem(SETUP_SEEN_KEY, '1');
    setShowSetup(false);
  }

  const conn = joined ? { roomId, identity, name } : null;
  const { roomState, connected, admissionTicket, fatalError, send } = useRoomState(conn);
  const { participants, state, error, cameraError, micEnabled, toggleMic } = useLiveKitRoom(lk);
  const identifier = useIdentify();
  const [rejoining, setRejoining] = useState(false);

  async function handleJoin(playerName: string, deviceId: string | undefined) {
    setStoredName(playerName);
    setName(playerName);
    setDeviceId(deviceId);
    setVideoAuthError(null);
    setJoined(true);
  }

  // Join the state room first. The server sends a capability only after accepting this socket;
  // presenting that capability is what authorizes a LiveKit token for the same room + identity.
  useEffect(() => {
    if (!joined || !admissionTicket || lk || fatalError) return;
    let cancelled = false;
    setVideoAuthError(null);
    getToken(roomId, identity, name, admissionTicket)
      .then((tok) => {
        if (!cancelled) setLk({ url: tok.url, token: tok.token, deviceId });
      })
      .catch((err) => {
        if (!cancelled) {
          setVideoAuthError(err instanceof Error ? err.message : 'Failed to authorize video');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [joined, admissionTicket, lk, fatalError, roomId, identity, name, deviceId]);

  /** Recover from a dropped LiveKit session: mint a fresh token (a new token string re-runs the
   *  connect effect with a fresh Room) while keeping the chosen camera. */
  async function rejoin() {
    setRejoining(true);
    setVideoAuthError(null);
    try {
      if (!admissionTicket) throw new Error('Waiting for room admission');
      const tok = await getToken(roomId, identity, name, admissionTicket);
      setLk((prev) => ({ url: tok.url, token: tok.token, deviceId: prev?.deviceId ?? deviceId }));
    } catch (err) {
      setVideoAuthError(err instanceof Error ? err.message : 'Failed to authorize video');
    } finally {
      setRejoining(false);
    }
  }

  // A fatal ws rejection (room full) means we're not in this room — stop publishing video too,
  // otherwise the camera keeps streaming to LiveKit behind the error screen.
  useEffect(() => {
    if (fatalError) setLk(null);
  }, [fatalError]);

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

  const players = roomState?.players ?? [];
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

  const connecting =
    state === ConnectionState.Connecting ||
    (!connected && joined) ||
    (!lk && !videoAuthError && !fatalError);
  // Video down while the rest of the session is up — initial connect failure (`error` set) or a
  // mid-session drop (server restart, resume window exceeded). Offer a rejoin instead of freezing.
  const videoDown = state === ConnectionState.Disconnected && !connecting;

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
          {state}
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
              <p className="text-red-400">
                {error || videoAuthError
                  ? "Couldn't connect to the video server."
                  : 'Video connection lost.'}
              </p>
              {(error || videoAuthError) && (
                <p className="text-sm text-ink-300/60">{error ?? videoAuthError}</p>
              )}
              <button
                onClick={rejoin}
                disabled={rejoining}
                className="rounded-md bg-ink-500 px-4 py-2 text-sm text-white hover:bg-ink-500/80 disabled:opacity-50"
              >
                {rejoining ? 'Reconnecting…' : 'Reconnect'}
              </button>
              <p className="text-xs text-ink-300/40">
                In local dev, make sure <code className="font-mono">livekit-server --dev</code> is
                running and the API server points at it.
              </p>
            </div>
          </div>
        ) : connecting && seats.length === 0 ? (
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
