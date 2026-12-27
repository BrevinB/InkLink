// One Durable Object per room: the authority for names/lore/turn/layout. State is written to the
// object's own storage on every change, so a deploy or restart only costs players a reconnect.
// Sockets use the hibernation API: an idle table is evicted from memory while staying connected,
// so nothing a later message needs may live only in a field.
import { DurableObject } from 'cloudflare:workers';
import {
  ClientMessageSchema,
  MAX_PLAYERS,
  type PlayerMedia,
  type RoomState,
  type ServerMessage,
} from '@inklink/shared';
import type { Env } from './env.js';
import { addPlayer, applyMessage, createRoomState, hasPlayer, removePlayer } from './roomState.js';
import { cleanName } from './sanitize.js';

// Player identities are capped at MAX_PLAYERS, but each identity may hold several sockets (tabs).
// Without this cap an attacker could attach thousands of sockets to one identity and turn every
// state change into an O(sockets²) broadcast storm — the per-socket flood guard can't see that.
export const MAX_SOCKETS_PER_ROOM = 12; // 4 players × a few tabs each

/** How long a disconnected player keeps their seat while others are still at the table. */
export const PLAYER_GRACE_MS = 90_000;
/** How long an empty room (abandoned, or created and not yet joined) keeps its state. */
export const EMPTY_ROOM_MS = 60 * 60_000;
/** Occupied rooms re-check themselves in case a socket vanished without a close event. */
const OCCUPIED_CHECK_MS = 10 * 60_000;
/** Normal, going away (tab closed), and close() without a code. */
const DELIBERATE_CLOSE = new Set([1000, 1001, 1005]);
/** One to send and one to receive per tab, plus replacements after a dropped connection. */
const MAX_MEDIA_SESSIONS = 8;

interface StoredRoom {
  state: RoomState;
  /** Wall-clock ms when the room last had zero sockets (or was created). */
  emptySince: number;
  /** identity -> ms when their last socket left. */
  disconnectedAt: Record<string, number>;
  /** identity -> video sessions they opened, newest last. Kept out of the broadcast state. */
  mediaSessions?: Record<string, string[]>;
}

/** Survives hibernation alongside each socket. */
interface Seat {
  identity: string;
  /** Unforgeable capability, delivered only to a socket that passed admission. */
  ticket: string;
}

export class Room extends DurableObject<Env> {
  /** Per-socket flood guard. Losing it to hibernation is fine: an idle socket isn't flooding. */
  private windows = new WeakMap<WebSocket, { start: number; count: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Answered by the runtime without waking the object; keeps idle connections from timing out.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  /** Reserve a freshly generated id. False if the room already exists. */
  async create(roomId: string): Promise<boolean> {
    if (this.load()) return false;
    this.save({ state: createRoomState(roomId), emptySince: Date.now(), disconnectedAt: {} });
    await this.scheduleSweep(EMPTY_ROOM_MS);
    return true;
  }

  info(): { exists: boolean; playerCount: number } {
    const room = this.load();
    return { exists: !!room, playerCount: room?.state.players.length ?? 0 };
  }

  /** Video requests need the ticket of a live admitted socket, and only touch their own session. */
  ownsMedia(identity: string, ticket: string, session?: string): boolean {
    const admitted = this.sockets().some((ws) => {
      const seat = seatOf(ws);
      return seat?.identity === identity && seat.ticket === ticket;
    });
    if (!admitted) return false;
    return !session || !!this.load()?.mediaSessions?.[identity]?.includes(session);
  }

  addMediaSession(identity: string, session: string): void {
    const room = this.load();
    if (!room) return;
    const owned = [...(room.mediaSessions?.[identity] ?? []), session].slice(-MAX_MEDIA_SESSIONS);
    room.mediaSessions = { ...room.mediaSessions, [identity]: owned };
    this.save(room);
  }

  publications(): PlayerMedia[] {
    return this.load()?.state.players.flatMap((p) => p.media ?? []) ?? [];
  }

  setMedia(identity: string, media: PlayerMedia | undefined): void {
    const room = this.load();
    if (!room) return;
    const players = room.state.players.map((p) => (p.id === identity ? { ...p, media } : p));
    room.state = { ...room.state, players };
    this.save(room);
    this.broadcast(room.state);
  }

  /** WebSocket upgrade. The Worker has already validated and normalized the query. */
  override async fetch(request: Request): Promise<Response> {
    const query = new URL(request.url).searchParams;
    const roomId = query.get('roomId')!;
    const identity = query.get('identity')!;
    const now = Date.now();
    const others = this.sockets();
    // Joining a shared link auto-creates the room.
    const room = this.load() ?? {
      state: createRoomState(roomId),
      emptySince: now,
      disconnectedAt: {},
    };

    if (others.length >= MAX_SOCKETS_PER_ROOM) {
      return rejectSocket('Too many connections — close other tabs.');
    }
    if (!hasPlayer(room.state, identity) && room.state.players.length >= MAX_PLAYERS) {
      this.dropStalePlayers(room, now); // don't let long-gone players hold a full room
      if (room.state.players.length >= MAX_PLAYERS) {
        return rejectSocket(`Room is full (max ${MAX_PLAYERS} players).`);
      }
    }
    // First one back to an empty room: give everyone else a full grace period to return too.
    if (others.length === 0) {
      for (const id of Object.keys(room.disconnectedAt)) room.disconnectedAt[id] = now;
    }

    const { 0: client, 1: server } = new WebSocketPair();
    const ticket = makeTicket();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ identity, ticket } satisfies Seat);

    delete room.disconnectedAt[identity];
    room.state = addPlayer(room.state, identity, cleanName(query.get('name') ?? undefined));
    this.save(room);
    this.broadcast(room.state);
    send(server, { type: 'admitted', ticket });
    await this.scheduleSweep(this.nextCheck(room));
    return new Response(null, { status: 101, webSocket: client });
  }

  override webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): void {
    // Counters/turn changes are infrequent: cap at 30 msgs/sec and drop the overflow.
    const now = Date.now();
    let window = this.windows.get(ws);
    if (!window || now - window.start > 1000) {
      window = { start: now, count: 0 };
      this.windows.set(ws, window);
    }
    if (++window.count > 30) return;
    if (typeof raw !== 'string' || raw.length > 4096) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    const result = ClientMessageSchema.safeParse(parsed);
    const seat = seatOf(ws);
    const room = this.load();
    if (!result.success || !seat || !room) return;

    const msg = result.data;
    const next =
      msg.type === 'join'
        ? // Same hygiene as the upgrade path — a post-connect join must not bypass the name cap.
          addPlayer(room.state, seat.identity, cleanName(msg.name))
        : applyMessage(room.state, msg, seat.identity);
    if (next === room.state) return;
    room.state = next;
    this.save(room);
    this.broadcast(next);
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    // The tab was closed or left on purpose, so its video is gone too. After a network drop or a
    // deploy (any other code) video is probably still flowing: leave it announced. If the player has
    // another tab sending video, that one notices and announces itself.
    const identity = seatOf(ws)?.identity;
    if (identity && DELIBERATE_CLOSE.has(code)) this.setMedia(identity, undefined);
    await this.leave(ws);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    await this.leave(ws);
  }

  /** Reclaim an abandoned room, or the seats of players who didn't come back. */
  override async alarm(): Promise<void> {
    const room = this.load();
    if (!room) return;
    const now = Date.now();
    const sockets = this.sockets();
    if (sockets.length === 0 && now - room.emptySince >= EMPTY_ROOM_MS) {
      await this.ctx.storage.deleteAll();
      return;
    }
    // A restart can drop sockets without a close event; start those players' clocks now.
    this.noteDisconnected(room, sockets, now);
    if (sockets.length > 0) {
      room.emptySince = now;
      const before = room.state;
      this.dropStalePlayers(room, now);
      if (room.state !== before) this.broadcast(room.state);
    }
    this.save(room);
    await this.scheduleSweep(this.nextCheck(room));
  }

  private async leave(ws: WebSocket): Promise<void> {
    const room = this.load();
    if (!room) return;
    const remaining = this.sockets().filter((other) => other !== ws);
    const now = Date.now();
    this.noteDisconnected(room, remaining, now);
    if (remaining.length === 0) room.emptySince = now;
    this.save(room);
    await this.scheduleSweep(this.nextCheck(room, remaining));
  }

  /** A player may have several tabs; they are only gone when the last one disconnects. */
  private noteDisconnected(room: StoredRoom, sockets: WebSocket[], now: number): void {
    const online = new Set(sockets.map((ws) => seatOf(ws)?.identity));
    for (const { id } of room.state.players) {
      if (online.has(id)) delete room.disconnectedAt[id];
      else room.disconnectedAt[id] ??= now;
    }
  }

  private dropStalePlayers(room: StoredRoom, now: number): void {
    for (const [identity, when] of Object.entries(room.disconnectedAt)) {
      if (now - when < PLAYER_GRACE_MS) continue;
      room.state = removePlayer(room.state, identity);
      delete room.disconnectedAt[identity];
      delete room.mediaSessions?.[identity];
    }
  }

  /** Ms until this room next needs attention. */
  private nextCheck(room: StoredRoom, sockets = this.sockets()): number {
    const now = Date.now();
    if (sockets.length === 0) return room.emptySince + EMPTY_ROOM_MS - now;
    const expiries = Object.values(room.disconnectedAt).map((when) => when + PLAYER_GRACE_MS - now);
    return Math.min(OCCUPIED_CHECK_MS, ...expiries);
  }

  private scheduleSweep(ms: number): Promise<void> {
    return this.ctx.storage.setAlarm(Date.now() + Math.max(ms, 1000));
  }

  private load(): StoredRoom | undefined {
    return this.ctx.storage.kv.get<StoredRoom>('room');
  }

  private save(room: StoredRoom): void {
    this.ctx.storage.kv.put('room', room);
  }

  private sockets(): WebSocket[] {
    return this.ctx.getWebSockets().filter((ws) => ws.readyState === WebSocket.OPEN);
  }

  private broadcast(state: RoomState): void {
    for (const ws of this.sockets()) send(ws, { type: 'state', state });
  }
}

/** Browsers can't read a failed upgrade's status, so accept, explain, then close with 1008. */
export function rejectSocket(message: string): Response {
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  send(server, { type: 'error', message });
  server.close(1008, message);
  return new Response(null, { status: 101, webSocket: client });
}

function seatOf(ws: WebSocket): Seat | null {
  return ws.deserializeAttachment() as Seat | null;
}

function send(ws: WebSocket, msg: ServerMessage): void {
  try {
    ws.send(JSON.stringify(msg));
  } catch {
    // ignore individual send failures; the close handler will clean up
  }
}

function makeTicket(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
