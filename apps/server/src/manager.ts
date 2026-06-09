// In-memory room registry + broadcast. Decoupled from Fastify/ws (sockets are an interface) so
// it can be unit-tested without a real WebSocket. Rooms are ephemeral; an empty room is GC'd.
import {
  MAX_PLAYERS,
  type RoomState,
  type ClientMessage,
  type ServerMessage,
} from '@inklink/shared';
import { addPlayer, applyMessage, createRoomState, hasPlayer, removePlayer } from './roomState.js';

export interface Socket {
  send(data: string): void;
}

interface Room {
  state: RoomState;
  sockets: Map<Socket, string>; // socket -> identity
  /** Wall-clock ms when the room was created; used to reclaim never-joined rooms. */
  emptySince: number;
}

export class RoomManager {
  private rooms = new Map<string, Room>();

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
      room = { state: createRoomState(roomId), sockets: new Map(), emptySince: Date.now() };
      this.rooms.set(roomId, room);
    }
    return room;
  }

  /** Returns false (without registering the socket) if the room is full for a new identity. */
  join(roomId: string, socket: Socket, identity: string, name: string): boolean {
    const room = this.ensureRoom(roomId);
    const isExisting = hasPlayer(room.state, identity);
    if (!isExisting && room.state.players.length >= MAX_PLAYERS) {
      this.sendTo(socket, { type: 'error', message: `Room is full (max ${MAX_PLAYERS} players).` });
      return false;
    }
    room.sockets.set(socket, identity);
    room.state = addPlayer(room.state, identity, name);
    this.sendTo(socket, { type: 'state', state: room.state });
    this.broadcast(roomId);
    return true;
  }

  /** Reclaim rooms that were created (e.g. via REST) but never had a socket connect. Rooms that
   *  had players are already deleted by leave() when their last socket disconnects. */
  sweepEmpty(maxAgeMs: number): void {
    const now = Date.now();
    for (const [id, room] of this.rooms) {
      if (room.sockets.size === 0 && now - room.emptySince > maxAgeMs) this.rooms.delete(id);
    }
  }

  message(roomId: string, identity: string, msg: ClientMessage): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    if (msg.type === 'join') {
      room.state = addPlayer(room.state, identity, msg.name);
    } else {
      room.state = applyMessage(room.state, msg, identity);
    }
    this.broadcast(roomId);
  }

  leave(roomId: string, socket: Socket): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    const identity = room.sockets.get(socket);
    room.sockets.delete(socket);
    if (identity && !this.isStillConnected(room, identity)) {
      room.state = removePlayer(room.state, identity);
    }
    if (room.sockets.size === 0) {
      this.rooms.delete(roomId);
    } else {
      this.broadcast(roomId);
    }
  }

  /** A player may have multiple tabs; only drop the slot when the last one disconnects. */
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
