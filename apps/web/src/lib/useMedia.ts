// React adapter for MediaClient: one client per joined room, fed by room state.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PlayerSlot } from '@inklink/shared';
import { mediaApi } from './api.js';
import { INITIAL_SNAPSHOT, MediaClient, type MediaStatus, type Quality } from './mediaClient.js';

export interface ParticipantInfo {
  identity: string;
  name: string;
  isLocal: boolean;
  videoTrack: MediaStreamTrack | undefined;
  /** Announced but nothing is arriving. */
  stalled: boolean;
  quality: Quality;
}

export interface MediaOptions {
  roomId: string;
  identity: string;
  name: string;
  /** Camera deviceId chosen on the join screen. */
  deviceId?: string;
}

export function useMedia(
  opts: MediaOptions | null,
  ticket: string | null,
  players: PlayerSlot[],
): {
  participants: ParticipantInfo[];
  status: MediaStatus;
  error: string | null;
  cameraError: string | null;
  micEnabled: boolean;
  toggleMic: () => void;
  /** Start over after giving up. */
  reconnect: () => void;
} {
  const [snapshot, setSnapshot] = useState(INITIAL_SNAPSHOT);
  const [attempt, setAttempt] = useState(0);
  const clientRef = useRef<MediaClient | null>(null);
  // A state-socket reconnect issues a new ticket; the video connection carries on and just uses it.
  const ticketRef = useRef(ticket);
  ticketRef.current = ticket;
  const playersRef = useRef(players);
  playersRef.current = players;

  const [admitted, setAdmitted] = useState(false);
  useEffect(() => {
    if (ticket) setAdmitted(true);
  }, [ticket]);

  const { roomId, identity, deviceId } = opts ?? {};
  useEffect(() => {
    if (!roomId || !identity || !admitted) return;
    setSnapshot(INITIAL_SNAPSHOT);
    const client = new MediaClient(
      mediaApi(roomId, identity, () => ticketRef.current),
      setSnapshot,
    );
    clientRef.current = client;
    client.setRoom(playersRef.current, identity);
    void client.start(deviceId);
    return () => {
      client.stop();
      clientRef.current = null;
    };
  }, [roomId, identity, deviceId, admitted, attempt]);

  useEffect(() => {
    if (identity) clientRef.current?.setRoom(players, identity);
  }, [players, identity]);

  const participants = useMemo((): ParticipantInfo[] => {
    if (!opts) return [];
    const local: ParticipantInfo = {
      identity: opts.identity,
      name: opts.name,
      isLocal: true,
      videoTrack: snapshot.local.track,
      stalled: false,
      quality: snapshot.local.quality,
    };
    const others = players
      .filter((p) => p.id !== opts.identity)
      .map((p): ParticipantInfo => {
        const feed = snapshot.remote[p.id];
        return {
          identity: p.id,
          name: p.name,
          isLocal: false,
          videoTrack: feed?.track,
          stalled: feed?.quality === 'lost',
          quality: feed?.quality ?? 'unknown',
        };
      });
    return [local, ...others];
  }, [opts?.identity, opts?.name, players, snapshot]);

  return {
    participants,
    status: snapshot.status,
    error: snapshot.error,
    cameraError: snapshot.cameraError,
    micEnabled: snapshot.micEnabled,
    toggleMic: useCallback(() => void clientRef.current?.toggleMic(), []),
    reconnect: useCallback(() => setAttempt((n) => n + 1), []),
  };
}
