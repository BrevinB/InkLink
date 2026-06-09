// LiveKit media hook: connects, publishes the overhead camera, and tracks every participant's
// camera track for rendering. All livekit-client API surface lives here + in ParticipantTile, so
// SDK drift is contained. Audio (mic) is off by default to avoid echo during local 2-tab testing.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ConnectionQuality,
  ConnectionState,
  type Participant,
  type RemoteTrack,
  Room,
  RoomEvent,
  Track,
  VideoPresets,
} from 'livekit-client';

export interface ParticipantInfo {
  identity: string;
  name: string;
  isLocal: boolean;
  videoTrack: Track | undefined;
  videoMuted: boolean;
  quality: ConnectionQuality;
}

export interface LiveKitConnectOptions {
  url: string;
  token: string;
  /** Camera deviceId chosen on the join screen. */
  deviceId?: string;
}

function cameraOf(p: Participant): { track: Track | undefined; muted: boolean } {
  const pub = p.getTrackPublication(Track.Source.Camera);
  return { track: pub?.track, muted: pub?.isMuted ?? !pub?.track };
}

function snapshot(room: Room): ParticipantInfo[] {
  const lp = room.localParticipant;
  const lc = cameraOf(lp);
  const list: ParticipantInfo[] = [
    {
      identity: lp.identity,
      name: lp.name || lp.identity,
      isLocal: true,
      videoTrack: lc.track,
      videoMuted: lc.muted,
      quality: lp.connectionQuality,
    },
  ];
  for (const rp of room.remoteParticipants.values()) {
    const rc = cameraOf(rp);
    list.push({
      identity: rp.identity,
      name: rp.name || rp.identity,
      isLocal: false,
      videoTrack: rc.track,
      videoMuted: rc.muted,
      quality: rp.connectionQuality,
    });
  }
  return list;
}

export function useLiveKitRoom(opts: LiveKitConnectOptions | null): {
  room: Room | null;
  participants: ParticipantInfo[];
  state: ConnectionState;
  error: string | null;
  micEnabled: boolean;
  toggleMic: () => void;
} {
  const [participants, setParticipants] = useState<ParticipantInfo[]>([]);
  const [state, setState] = useState<ConnectionState>(ConnectionState.Disconnected);
  const [error, setError] = useState<string | null>(null);
  const [micEnabled, setMicEnabled] = useState(false);
  const roomRef = useRef<Room | null>(null);

  useEffect(() => {
    if (!opts) return;
    const room = new Room({ adaptiveStream: true, dynacast: true });
    roomRef.current = room;
    let cancelled = false;

    const update = () => setParticipants(snapshot(room));
    const onState = (s: ConnectionState) => setState(s);

    const trackEvents: RoomEvent[] = [
      RoomEvent.TrackSubscribed,
      RoomEvent.TrackUnsubscribed,
      RoomEvent.TrackMuted,
      RoomEvent.TrackUnmuted,
      RoomEvent.ParticipantConnected,
      RoomEvent.ParticipantDisconnected,
      RoomEvent.LocalTrackPublished,
      RoomEvent.LocalTrackUnpublished,
      RoomEvent.ConnectionQualityChanged,
    ];
    trackEvents.forEach((e) => room.on(e, update));
    room.on(RoomEvent.ConnectionStateChanged, onState);

    // Remote audio isn't auto-played — attach subscribed audio tracks to hidden elements. Track
    // the elements we create and remove them explicitly: livekit-client empties the track's
    // attachedElements before emitting Unsubscribed, so track.detach()'s return value is useless.
    const audioEls = new Map<RemoteTrack, HTMLMediaElement>();
    const onSubscribed = (track: RemoteTrack) => {
      if (track.kind !== Track.Kind.Audio) return;
      const el = track.attach();
      el.style.display = 'none';
      document.body.appendChild(el);
      audioEls.set(track, el);
    };
    const onUnsubscribed = (track: RemoteTrack) => {
      if (track.kind !== Track.Kind.Audio) return;
      track.detach();
      audioEls.get(track)?.remove();
      audioEls.delete(track);
    };
    room.on(RoomEvent.TrackSubscribed, onSubscribed);
    room.on(RoomEvent.TrackUnsubscribed, onUnsubscribed);

    (async () => {
      try {
        await room.connect(opts.url, opts.token);
        if (cancelled) return;
        await room.localParticipant.setCameraEnabled(
          true,
          opts.deviceId
            ? { deviceId: opts.deviceId, resolution: VideoPresets.h720.resolution }
            : { resolution: VideoPresets.h720.resolution },
        );
        if (cancelled) return;
        update();
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Failed to connect');
      }
    })();

    return () => {
      cancelled = true;
      trackEvents.forEach((e) => room.off(e, update));
      room.off(RoomEvent.ConnectionStateChanged, onState);
      room.off(RoomEvent.TrackSubscribed, onSubscribed);
      room.off(RoomEvent.TrackUnsubscribed, onUnsubscribed);
      audioEls.forEach((el) => el.remove());
      audioEls.clear();
      room.disconnect();
      roomRef.current = null;
    };
  }, [opts?.url, opts?.token, opts?.deviceId]);

  const toggleMic = useCallback(() => {
    const room = roomRef.current;
    if (!room) return;
    const next = !room.localParticipant.isMicrophoneEnabled;
    room.localParticipant.setMicrophoneEnabled(next);
    setMicEnabled(next);
  }, []);

  return { room: roomRef.current, participants, state, error, micEnabled, toggleMic };
}
