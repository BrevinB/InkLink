// In-memory room registry + broadcast. Decoupled from Fastify/ws (sockets are an interface) so
// it can be unit-tested without a real WebSocket. Rooms are ephemeral; an empty room is GC'd.
import {
  MAX_PLAYERS,
  type RoomState,
  type ClientMessage,
  type ServerMessage,
} from '@inklink/shared';
import { addPlayer, applyMessage, createRoomState, hasPlayer, removePlayer } from './roomState.js';
import { cleanName } from './sanitize.js';

export interface Socket {
  send(data: string): void;
}

// Player identities are capped at MAX_PLAYERS, but each identity may hold several sockets (tabs).
// Without these caps an attacker could attach thousands of sockets to one identity and turn every
// state change into an O(sockets²) broadcast storm — the per-socket flood guard can't see that.
export const MAX_SOCKETS_PER_ROOM = 12; // 4 players × a few tabs each
export const MAX_SOCKETS_TOTAL = 1000; // process-wide backstop

interface Room {
  state: RoomState;
  sockets: Map<Socket, string>; // socket -> identity
  /** Wall-clock ms when the room last had zero sockets (or was created). */
  emptySince: number;
  /** identity -> ms when their last socket left. Slot is retained until the grace sweep. */
  disconnectedAt: Map<string, number>;
}

interface Admission {
  roomId: string;
  identity: string;
  socket: Socket;
}

export class RoomManager {
  private rooms = new Map<string, Room>();
  /** Unforgeable capabilities delivered only to sockets that passed room admission. */
  private admissions = new Map<string, Admission>();
  private totalSockets = 0;

  has(roomId: string): boolean {
    return this.rooms.has(roomId);
  }

  playerCount(roomId: string): number {
    return this.rooms.get(roomId)?.state.players.length ?? 0;
  }

  /** Ensure a room exists (created on first reference — joining a shared link auto-creates). */
  ensureRoom(roomId: string): Room {
    let room = this.rooms.get(roomId);
    if (!room) {
      room = {
        state: createRoomState(roomId),
        sockets: new Map(),
        emptySince: Date.now(),
        disconnectedAt: new Map(),
      };
      this.rooms.set(roomId, room);
    }
    return room;
  }

  /** Returns false (without registering the socket) if the room is full for a new identity,
   *  or the room / process is at its socket cap. */
  join(roomId: string, socket: Socket, identity: string, name: string, ticket?: string): boolean {
    const room = this.ensureRoom(roomId);
    const isExisting = hasPlayer(room.state, identity);
    if (!isExisting && room.state.players.length >= MAX_PLAYERS) {
      this.sendTo(socket, { type: 'error', message: `Room is full (max ${MAX_PLAYERS} players).` });
      return false;
    }
    if (room.sockets.size >= MAX_SOCKETS_PER_ROOM || this.totalSockets >= MAX_SOCKETS_TOTAL) {
      this.sendTo(socket, { type: 'error', message: 'Too many connections — close other tabs.' });
      return false;
    }
    room.sockets.set(socket, identity);
    this.totalSockets++;
    if (ticket) this.admissions.set(ticket, { roomId, identity, socket });
    room.disconnectedAt.delete(identity); // back online within grace -> keep existing slot/state
    room.state = addPlayer(room.state, identity, name);
    this.sendTo(socket, { type: 'state', state: room.state });
    this.broadcast(roomId);
    return true;
  }

  /** A media token may only be minted for the exact room + identity of a live admitted socket. */
  canMintToken(roomId: string, identity: string, ticket: string): boolean {
    const admission = this.admissions.get(ticket);
    if (!admission || admission.roomId !== roomId || admission.identity !== identity) return false;
    return this.rooms.get(roomId)?.sockets.get(admission.socket) === identity;
  }

  /**
   * Reclaim stale state: delete rooms with no sockets older than graceMs, and remove players
   * disconnected longer than graceMs from still-active rooms. Run periodically. The grace window
   * lets a refresh / network blip reconnect without losing the room or a player's lore/ink.
   */
  sweep(graceMs: number): void {
    const now = Date.now();
    for (const [id, room] of this.rooms) {
      if (room.sockets.size === 0 && now - room.emptySince > graceMs) {
        this.rooms.delete(id);
        continue;
      }
      let changed = false;
      for (const [identity, when] of room.disconnectedAt) {
        if (now - when > graceMs && !this.isStillConnected(room, identity)) {
          room.state = removePlayer(room.state, identity);
          room.disconnectedAt.delete(identity);
          changed = true;
        }
      }
      if (changed) this.broadcast(id);
    }
  }

  message(roomId: string, identity: string, msg: ClientMessage): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    if (msg.type === 'join') {
      // Same hygiene as the upgrade/REST paths — a post-connect join must not bypass the name cap.
      room.state = addPlayer(room.state, identity, cleanName(msg.name));
    } else {
      room.state = applyMessage(room.state, msg, identity);
    }
    this.broadcast(roomId);
  }

  leave(roomId: string, socket: Socket): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    const identity = room.sockets.get(socket);
    if (room.sockets.delete(socket)) {
      this.totalSockets--;
      for (const [ticket, admission] of this.admissions) {
        if (admission.socket === socket) this.admissions.delete(ticket);
      }
    }
    // Retain the player slot (lore/ink) for the grace window so a reconnect keeps state.
    if (identity && !this.isStillConnected(room, identity)) {
      room.disconnectedAt.set(identity, Date.now());
    }
    if (room.sockets.size === 0) room.emptySince = Date.now();
  }

  /** A player may have multiple tabs; only consider them gone when the last one disconnects. */
  private isStillConnected(room: Room, identity: string): boolean {
    for (const id of room.sockets.values()) if (id === identity) return true;
    return false;
  }

  private broadcast(roomId: string): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    const payload: ServerMessage = { type: 'state', state: room.state };
    const data = JSON.stringify(payload);
    for (const socket of room.sockets.keys()) {
      try {
        socket.send(data);
      } catch {
        // ignore individual send failures; close handler will clean up
      }
    }
  }

  private sendTo(socket: Socket, msg: ServerMessage): void {
    try {
      socket.send(JSON.stringify(msg));
    } catch {
      /* ignore */
    }
  }
}
