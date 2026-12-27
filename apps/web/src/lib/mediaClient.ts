// Video/audio over Cloudflare's SFU: one RTCPeerConnection sends our camera and mic, another receives
// everyone else's. Signalling goes through our own API (apps/server/src/media.ts). Framework-free;
// useMedia.ts adapts it to React.
//
// Recovery is deliberately blunt: if a connection breaks, throw it away and build a new one. The
// camera itself stays open throughout, so your own preview never blinks.
import type { MediaKind, PlayerMedia } from '@inklink/shared';
import type { MediaApi } from './api.js';

export type MediaStatus = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';
export type Quality = 'good' | 'poor' | 'lost' | 'unknown';

export interface Feed {
  track: MediaStreamTrack | undefined;
  quality: Quality;
}

export interface MediaSnapshot {
  status: MediaStatus;
  /** Why we gave up connecting. */
  error: string | null;
  /** Camera failure; the connection itself may be fine. */
  cameraError: string | null;
  micEnabled: boolean;
  local: Feed;
  /** Keyed by player identity. */
  remote: Record<string, Feed>;
}

export const INITIAL_SNAPSHOT: MediaSnapshot = {
  status: 'connecting',
  error: null,
  cameraError: null,
  micEnabled: false,
  local: { track: undefined, quality: 'unknown' },
  remote: {},
};

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }],
  bundlePolicy: 'max-bundle',
};
const CONNECT_TIMEOUT_MS = 12_000;
/** The SFU forgets a silent track after 30s, so replace a broken connection well before that. */
const DISCONNECT_GRACE_MS = 5_000;
const STATS_MS = 2_000;
const NO_DATA_MS = 5_000;
/** A feed that is announced but silent this long is subscribed to again. */
const RESUBSCRIBE_MS = 12_000;
const MAX_FAILURES = 6;

interface Subscription {
  player: string;
  publication: string;
  kind: MediaKind;
  mid: string;
  track?: MediaStreamTrack;
  audio?: HTMLAudioElement;
  bytes: number;
  lastDataAt: number;
  quality: Quality;
}

interface Peer {
  pc: RTCPeerConnection;
  session?: string;
}

const subKey = (publication: string, kind: MediaKind) => `${publication}/${kind}`;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const message = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

export class MediaClient {
  private snapshot = INITIAL_SNAPSHOT;
  private stopped = false;

  private camera?: MediaStreamTrack;
  private mic?: MediaStreamTrack;
  private sender?: Peer;
  /** Our session, once connected and announced to the room. */
  private live?: { session: string; media: Omit<PlayerMedia, 'id'> };
  private announcing = false;

  private receiver?: Peer;
  private subs = new Map<string, Subscription>();
  private wanted = new Map<string, { player: string; publication: string; kind: MediaKind }>();
  private syncing = false;
  private syncAgain = false;

  /** SDP exchanges on one connection must never overlap. */
  private sendQueue: Promise<unknown> = Promise.resolve();
  private failures = 0;
  private statsTimer: ReturnType<typeof setInterval>;

  constructor(
    private api: MediaApi,
    private onChange: (snapshot: MediaSnapshot) => void,
  ) {
    this.statsTimer = setInterval(() => void this.pollStats(), STATS_MS);
  }

  async start(deviceId?: string): Promise<void> {
    await this.openCamera(deviceId);
    if (this.stopped) return;
    if (this.camera) this.queueSend(() => this.connectSender());
    else this.update({ status: 'connected' }); // no camera: still at the table, just watching
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    clearInterval(this.statsTimer);
    this.sender?.pc.close();
    this.dropReceiver();
    this.camera?.stop();
    this.mic?.stop();
  }

  /** What the room says each player is sending. Call on every room-state change. */
  setRoom(players: { id: string; media?: PlayerMedia }[], self: string): void {
    this.wanted.clear();
    for (const { id: player, media } of players) {
      if (player === self) {
        // The room lost track of our video (seat reclaimed while offline, or another tab of ours
        // closed) but it is still flowing: announce it again.
        if (!media && this.live) {
          void this.announce(this.live.session, this.live.media).catch(() => {});
        }
        continue;
      }
      if (!media) continue;
      for (const kind of ['camera', 'mic'] as const) {
        if (media[kind]) {
          this.wanted.set(subKey(media.id, kind), { player, publication: media.id, kind });
        }
      }
    }
    void this.sync();
  }

  async toggleMic(): Promise<void> {
    if (this.mic) {
      this.mic.enabled = !this.mic.enabled; // muted still sends silence, keeping the track alive
    } else {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        const track = stream.getAudioTracks()[0];
        if (this.stopped) track?.stop();
        if (this.stopped || !track) return;
        this.mic = track;
        this.queueSend(() => (this.sender ? this.addMic() : this.connectSender()));
      } catch {
        /* permission denied / no device — report the real state below */
      }
    }
    this.update({ micEnabled: !!this.mic?.enabled });
  }

  // ── camera ────────────────────────────────────────────────────────────────────────────────────

  private async openCamera(deviceId?: string): Promise<void> {
    try {
      // Capture at 1080p, not 720p: card recognition matches art features, and resolution is the
      // single biggest accuracy lever for the common across-the-table webcam (a card that's ~125px
      // at 720p is ~190px at 1080p — the difference between unrecognizable and recognizable). The
      // browser caps to the camera's real max if it can't do 1080p. 20fps: fewer, sharper frames.
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { deviceId, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 20 } },
      });
      const track = stream.getVideoTracks()[0];
      if (!track) throw new Error('Could not start the camera');
      if (this.stopped) return track.stop();
      this.camera = track;
      // Unplugged, or taken by another app: try to get it back once, without a new connection.
      track.addEventListener('ended', () => void this.reopenCamera(deviceId));
      this.update({ cameraError: null, local: { ...this.snapshot.local, track } });
    } catch (err) {
      this.camera = undefined;
      this.update({
        cameraError: message(err, 'Could not start the camera'),
        local: { track: undefined, quality: 'unknown' },
      });
    }
  }

  private async reopenCamera(deviceId?: string): Promise<void> {
    await wait(1000);
    if (this.stopped) return;
    await this.openCamera(deviceId);
    const sender = this.sender?.pc.getSenders().find((s) => s.track?.kind === 'video');
    await sender?.replaceTrack(this.camera ?? null).catch(() => {});
  }

  // ── sending ───────────────────────────────────────────────────────────────────────────────────

  private queueSend(job: () => Promise<void>): void {
    this.sendQueue = this.sendQueue.then(async () => {
      if (this.stopped) return;
      try {
        await job();
        this.failures = 0;
      } catch (err) {
        this.fail(err);
      }
    });
  }

  private async connectSender(): Promise<void> {
    this.sender?.pc.close();
    this.live = undefined;
    const peer: Peer = { pc: new RTCPeerConnection(RTC_CONFIG) };
    this.sender = peer;
    this.watch(peer, () => {
      if (this.sender !== peer) return;
      this.update({ status: 'reconnecting' });
      this.queueSend(() => (this.sender === peer ? this.connectSender() : Promise.resolve()));
    });

    const tracks: { transceiver: RTCRtpTransceiver; kind: MediaKind }[] = [];
    if (this.camera) {
      // Recognition runs on whatever the network delivers, so send the camera at HIGH quality: a card
      // table is nearly static, so spend bitrate on spatial detail (sharp card art) rather than
      // framerate. Viewers on a slow connection get a smaller layer. Rids sort best-first.
      const transceiver = peer.pc.addTransceiver(this.camera, {
        direction: 'sendonly',
        sendEncodings: [
          { rid: 'f', maxBitrate: 4_000_000, maxFramerate: 20 },
          { rid: 'h', scaleResolutionDownBy: 2, maxBitrate: 900_000, maxFramerate: 20 },
          { rid: 'q', scaleResolutionDownBy: 3, maxBitrate: 400_000, maxFramerate: 20 },
        ],
      });
      tracks.push({ transceiver, kind: 'camera' });
    }
    if (this.mic) tracks.push({ transceiver: this.addMicTransceiver(peer), kind: 'mic' });
    if (tracks.length === 0) return;
    await this.negotiateSend(peer, tracks);
    this.update({ status: 'connected', error: null });
  }

  private async addMic(): Promise<void> {
    const peer = this.sender;
    if (!peer || !this.mic) return;
    // A reconnect that ran first already included the mic.
    if (peer.pc.getSenders().some((s) => s.track === this.mic)) return;
    await this.negotiateSend(peer, [{ transceiver: this.addMicTransceiver(peer), kind: 'mic' }]);
  }

  private addMicTransceiver(peer: Peer): RTCRtpTransceiver {
    return peer.pc.addTransceiver(this.mic!, { direction: 'sendonly' });
  }

  private async negotiateSend(
    peer: Peer,
    tracks: { transceiver: RTCRtpTransceiver; kind: MediaKind }[],
  ): Promise<void> {
    const { pc } = peer;
    await pc.setLocalDescription(await pc.createOffer());
    await gathered(pc);
    const offer = pc.localDescription!.sdp;
    const res = await this.api.publish({
      session: peer.session,
      offer,
      tracks: tracks.map(({ transceiver, kind }) => ({ mid: transceiver.mid!, kind })),
    });
    peer.session = res.session;
    await pc.setRemoteDescription({ type: 'answer', sdp: res.answer });
    await connected(pc);
    if (this.stopped || this.sender !== peer) return;
    await this.announce(res.session, {
      camera: !!this.camera,
      mic: !!this.mic,
      simulcast: offer.includes('a=simulcast:send'),
    });
  }

  private async announce(session: string, media: Omit<PlayerMedia, 'id'>): Promise<void> {
    if (this.announcing) return;
    this.announcing = true;
    try {
      await this.api.announce({ session, media });
      this.live = { session, media };
    } finally {
      this.announcing = false;
    }
  }

  // ── receiving ─────────────────────────────────────────────────────────────────────────────────

  /** Make our subscriptions match `wanted`, one exchange at a time. */
  private async sync(): Promise<void> {
    if (this.syncing) {
      this.syncAgain = true;
      return;
    }
    this.syncing = true;
    let retry = false;
    try {
      do {
        this.syncAgain = false;
        retry = !(await this.syncOnce());
      } while (this.syncAgain && !this.stopped);
    } catch (err) {
      console.warn('[media] receive failed, retrying', err);
      this.dropReceiver();
      retry = true;
    } finally {
      this.syncing = false;
    }
    if (retry && !this.stopped) {
      await wait(1500);
      if (!this.stopped) void this.sync();
    }
  }

  /** False if some feed wasn't available yet and should be retried. */
  private async syncOnce(): Promise<boolean> {
    const gone = [...this.subs].filter(([key]) => !this.wanted.has(key));
    if (gone.length > 0) {
      for (const [key, sub] of gone) {
        sub.audio?.remove();
        this.subs.delete(key);
      }
      this.refreshRemote();
      const session = this.receiver?.session;
      // Best effort: the publisher has usually ended it already.
      if (session) await this.api.close({ session, mids: gone.map(([, s]) => s.mid) }).catch(() => {});
    }

    const missing = [...this.wanted].filter(([key]) => !this.subs.has(key));
    if (missing.length === 0 || this.stopped) return true;

    if (!this.receiver) {
      const peer: Peer = { pc: new RTCPeerConnection(RTC_CONFIG) };
      this.receiver = peer;
      this.watch(peer, () => {
        if (this.receiver !== peer) return;
        this.dropReceiver();
        void this.sync();
      });
      peer.pc.addEventListener('track', (e) => this.onTrack(peer, e));
    }
    const peer = this.receiver;
    const res = await this.api.pull({
      session: peer.session,
      tracks: missing.map(([, { publication, kind }]) => ({ publication, kind })),
    });
    peer.session = res.session;
    let complete = true;
    missing.forEach(([key, want], i) => {
      const mid = res.mids[i];
      if (mid == null) complete = false;
      else {
        this.subs.set(key, { ...want, mid, bytes: 0, lastDataAt: Date.now(), quality: 'unknown' });
      }
    });
    if (res.offer) {
      const { pc } = peer;
      await pc.setRemoteDescription({ type: 'offer', sdp: res.offer });
      await pc.setLocalDescription(await pc.createAnswer());
      await gathered(pc);
      await this.api.answer({ session: res.session, answer: pc.localDescription!.sdp });
      await connected(pc);
    }
    return complete;
  }

  private onTrack(peer: Peer, event: RTCTrackEvent): void {
    if (this.receiver !== peer) return;
    const sub = [...this.subs.values()].find((s) => s.mid === event.transceiver.mid);
    if (!sub) return;
    sub.track = event.track;
    if (sub.kind === 'mic') {
      sub.audio = new Audio();
      sub.audio.srcObject = new MediaStream([event.track]);
      sub.audio.style.display = 'none';
      document.body.appendChild(sub.audio);
      void sub.audio.play().catch(() => {});
    }
    this.refreshRemote();
  }

  private dropReceiver(): void {
    const peer = this.receiver;
    this.receiver = undefined;
    for (const sub of this.subs.values()) sub.audio?.remove();
    this.subs.clear();
    peer?.pc.close();
    this.refreshRemote();
  }

  // ── health ────────────────────────────────────────────────────────────────────────────────────

  private watch({ pc }: Peer, onBroken: () => void): void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    pc.addEventListener('connectionstatechange', () => {
      clearTimeout(timer);
      if (this.stopped) return;
      if (pc.connectionState === 'failed') onBroken();
      if (pc.connectionState === 'disconnected') timer = setTimeout(onBroken, DISCONNECT_GRACE_MS);
    });
  }

  private fail(err: unknown): void {
    if (this.stopped) return;
    console.warn('[media] send failed', err);
    if (++this.failures >= MAX_FAILURES) {
      this.sender?.pc.close();
      this.sender = undefined;
      this.update({ status: 'disconnected', error: message(err, 'Failed to connect') });
      return;
    }
    this.update({ status: this.failures > 1 ? 'reconnecting' : this.snapshot.status });
    const delay = Math.min(500 * 2 ** this.failures, 8000);
    setTimeout(() => this.queueSend(() => this.connectSender()), delay);
  }

  private async pollStats(): Promise<void> {
    const now = Date.now();
    const { sender, receiver } = this;
    if (receiver) {
      const stats = await receiver.pc.getStats().catch(() => null);
      stats?.forEach((s) => {
        if (s.type !== 'inbound-rtp') return;
        const sub = [...this.subs.values()].find((x) => x.mid === s.mid);
        if (!sub) return;
        if (s.bytesReceived > sub.bytes) sub.lastDataAt = now;
        sub.bytes = s.bytesReceived;
        const loss = s.packetsLost / Math.max(1, s.packetsLost + s.packetsReceived);
        if (now - sub.lastDataAt > NO_DATA_MS) sub.quality = 'lost';
        else if (sub.bytes > 0) sub.quality = loss > 0.05 ? 'poor' : 'good';
      });
      let stale = false;
      for (const [key, sub] of this.subs) {
        if (now - sub.lastDataAt < RESUBSCRIBE_MS) continue;
        stale = true;
        sub.audio?.remove();
        this.subs.delete(key);
      }
      if (stale) void this.sync();
    }
    if (this.stopped) return;
    if (sender) {
      let quality: Quality = sender.pc.connectionState === 'connected' ? 'good' : 'lost';
      const stats = await sender.pc.getStats().catch(() => null);
      stats?.forEach((s) => {
        if (s.type === 'remote-inbound-rtp' && s.fractionLost > 0.05) quality = 'poor';
      });
      if (quality !== this.snapshot.local.quality) {
        this.update({ local: { ...this.snapshot.local, quality } });
      }
    }
    this.refreshRemote();
  }

  private refreshRemote(): void {
    const remote: Record<string, Feed> = {};
    for (const { player, kind, track, quality } of this.subs.values()) {
      if (kind === 'camera') remote[player] = { track, quality };
    }
    const before = this.snapshot.remote;
    const ids = Object.keys(remote);
    const same =
      ids.length === Object.keys(before).length &&
      ids.every(
        (id) => before[id]?.track === remote[id]!.track && before[id]?.quality === remote[id]!.quality,
      );
    if (!same) this.update({ remote });
  }

  private update(patch: Partial<MediaSnapshot>): void {
    if (this.stopped) return;
    this.snapshot = { ...this.snapshot, ...patch };
    this.onChange(this.snapshot);
  }
}

/** The SFU has public addresses, so a partial candidate list still connects: don't wait long. */
async function gathered(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === 'complete') return;
  await Promise.race([
    wait(1000),
    new Promise<void>((resolve) => {
      pc.addEventListener('icegatheringstatechange', () => {
        if (pc.iceGatheringState === 'complete') resolve();
      });
    }),
  ]);
}

async function connected(pc: RTCPeerConnection): Promise<void> {
  if (pc.connectionState === 'connected') return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => finish('Timed out reaching the video server'), CONNECT_TIMEOUT_MS);
    const check = () => {
      if (pc.connectionState === 'connected') finish();
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        finish('Could not reach the video server');
      }
    };
    const finish = (error?: string) => {
      clearTimeout(timer);
      pc.removeEventListener('connectionstatechange', check);
      if (error) reject(new Error(error));
      else resolve();
    };
    pc.addEventListener('connectionstatechange', check);
  });
}
