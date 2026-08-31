// LiveKit media hook: connects, publishes the overhead camera, and tracks every participant's
// camera track for rendering. All livekit-client API surface lives here + in ParticipantTile, so
// SDK drift is contained. Audio (mic) is off by default to avoid echo during local 2-tab testing.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ConnectionQuality,
  ConnectionState,
  type Participant,
  type RemoteTrack,
  RemoteTrackPublication,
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
  /** Request full-resolution delivery of this (remote) feed — adaptiveStream otherwise sends a
   *  layer sized to the small grid tile, which is too low-res to recognize cards. No-op for local. */
  boostQuality?: () => void;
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
    const pub = rp.getTrackPublication(Track.Source.Camera);
    const boostQuality =
      pub instanceof RemoteTrackPublication
        ? () => {
            try {
              // Override adaptiveStream's element-size heuristic: ask for the full publish size so
              // the highest simulcast layer is delivered for recognition.
              pub.setVideoDimensions({ width: 1920, height: 1080 });
            } catch {
              /* SDK shape drift — non-fatal */
            }
          }
        : undefined;
    list.push({
      identity: rp.identity,
      name: rp.name || rp.identity,
      isLocal: false,
      videoTrack: rc.track,
      videoMuted: rc.muted,
      quality: rp.connectionQuality,
      boostQuality,
    });
  }
  return list;
}

export function useLiveKitRoom(opts: LiveKitConnectOptions | null): {
  room: Room | null;
  participants: ParticipantInfo[];
  state: ConnectionState;
  /** LiveKit transport/session failure. */
  error: string | null;
  /** Camera acquisition/publish failure; the room itself may still be connected. */
  cameraError: string | null;
  micEnabled: boolean;
  toggleMic: () => void;
} {
  const [participants, setParticipants] = useState<ParticipantInfo[]>([]);
  const [state, setState] = useState<ConnectionState>(ConnectionState.Disconnected);
  const [error, setError] = useState<string | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [micEnabled, setMicEnabled] = useState(false);
  const roomRef = useRef<Room | null>(null);

  useEffect(() => {
    if (!opts) {
      setParticipants([]);
      setState(ConnectionState.Disconnected);
      setError(null);
      setCameraError(null);
      return;
    }
    const room = new Room({
      adaptiveStream: true,
      dynacast: true,
      // Recognition runs on whatever the network delivers, so publish the camera at HIGH quality:
      // a card table is nearly static, so we spend bitrate on spatial detail (sharp card art) rather
      // than framerate. 4 Mbps @ 20fps keeps cards crisp over the wire — the codec compression at the
      // default bitrate is the main reason a remote feed reads worse than the raw local camera.
      publishDefaults: {
        videoEncoding: { maxBitrate: 4_000_000, maxFramerate: 20 },
        videoSimulcastLayers: [VideoPresets.h540, VideoPresets.h360],
      },
    });
    roomRef.current = room;
    let cancelled = false;
    // A fresh Room starts with the mic off and no connect error — reflect that (matters on rejoin).
    setError(null);
    setCameraError(null);
    setMicEnabled(false);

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
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Failed to connect');
        return;
      }
      if (cancelled) return;
      update(); // A camera-less participant is still connected and can see the table.

      try {
        // Capture at 1080p, not 720p: card recognition matches art features, and resolution is the
        // single biggest accuracy lever for the common across-the-table webcam (a card that's ~125px
        // at 720p is ~190px at 1080p — the difference between unrecognizable and recognizable). The
        // browser caps to the camera's real max if it can't do 1080p.
        // 1080p at 20fps (not the preset's 30): fewer, sharper frames for recognition.
        const resolution = { ...VideoPresets.h1080.resolution, frameRate: 20 };
        await room.localParticipant.setCameraEnabled(
          true,
          opts.deviceId ? { deviceId: opts.deviceId, resolution } : { resolution },
        );
        if (!cancelled) update();
      } catch (e) {
        if (!cancelled) {
          setCameraError(e instanceof Error ? e.message : 'Could not start the camera');
          update();
        }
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

  const toggleMic = useCallback(async () => {
    const room = roomRef.current;
    if (!room) return;
    const next = !room.localParticipant.isMicrophoneEnabled;
    try {
      await room.localParticipant.setMicrophoneEnabled(next);
    } catch {
      /* permission denied / no device — fall through and report the real state */
    }
    // Reflect what actually happened, not what we asked for (denied mic must not show "Mic on").
    setMicEnabled(roomRef.current?.localParticipant.isMicrophoneEnabled ?? false);
  }, []);

  return {
    room: roomRef.current,
    participants,
    state,
    error,
    cameraError,
    micEnabled,
    toggleMic,
  };
}
