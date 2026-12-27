// Pure room-state reducers. The server is the authority for room state (names/lore/turn/layout);
// Video flows separately through the SFU; state only says who is sending what. Last-write-wins. These are
// pure functions (new state out) so they're trivially unit-testable.
import {
  type RoomState,
  type PlayerSlot,
  type ClientMessage,
  MAX_PLAYERS,
  LORE_MAX,
  INK_MAX,
} from '@inklink/shared';

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function createRoomState(roomId: string): RoomState {
  return { roomId, players: [], turn: { activePlayerId: '', turnNumber: 0 }, layout: 'grid' };
}

export function hasPlayer(state: RoomState, identity: string): boolean {
  return state.players.some((p) => p.id === identity);
}

/** Add a player (idempotent on identity). Returns the same reference if nothing changed or the
 *  room is full. The first player to join becomes the active turn. */
export function addPlayer(state: RoomState, identity: string, name: string): RoomState {
  const existing = state.players.find((p) => p.id === identity);
  if (existing) {
    if (existing.name === name) return state;
    return {
      ...state,
      players: state.players.map((p) => (p.id === identity ? { ...p, name } : p)),
    };
  }
  if (state.players.length >= MAX_PLAYERS) return state;
  const player: PlayerSlot = { id: identity, name, lore: 0, inkAvailable: 0 };
  const players = [...state.players, player];
  const turn = state.turn.activePlayerId ? state.turn : { ...state.turn, activePlayerId: identity };
  return { ...state, players, turn };
}

export function removePlayer(state: RoomState, identity: string): RoomState {
  if (!hasPlayer(state, identity)) return state;
  const players = state.players.filter((p) => p.id !== identity);
  let turn = state.turn;
  if (state.turn.activePlayerId === identity) {
    turn = { ...turn, activePlayerId: players[0]?.id ?? '' };
  }
  return { ...state, players, turn };
}

/** Apply a non-join client message. `fromIdentity` is the sender (unused for now — last-write-
 *  wins — but kept for future authorization/turn rules). */
export function applyMessage(
  state: RoomState,
  msg: ClientMessage,
  _fromIdentity: string,
): RoomState {
  switch (msg.type) {
    case 'join':
      return state; // handled by addPlayer at the connection layer
    case 'setLore':
      return {
        ...state,
        players: state.players.map((p) =>
          p.id === msg.playerId ? { ...p, lore: clamp(msg.lore, 0, LORE_MAX) } : p,
        ),
      };
    case 'adjustLore':
      return {
        ...state,
        players: state.players.map((p) =>
          p.id === msg.playerId ? { ...p, lore: clamp(p.lore + msg.delta, 0, LORE_MAX) } : p,
        ),
      };
    case 'setInk':
      return {
        ...state,
        players: state.players.map((p) =>
          p.id === msg.playerId ? { ...p, inkAvailable: clamp(msg.inkAvailable, 0, INK_MAX) } : p,
        ),
      };
    case 'adjustInk':
      return {
        ...state,
        players: state.players.map((p) =>
          p.id === msg.playerId
            ? { ...p, inkAvailable: clamp(p.inkAvailable + msg.delta, 0, INK_MAX) }
            : p,
        ),
      };
    case 'setTurn':
      // Only a current player can hold the turn — otherwise turn highlighting points at nobody.
      if (!hasPlayer(state, msg.activePlayerId)) return state;
      return { ...state, turn: { activePlayerId: msg.activePlayerId, turnNumber: msg.turnNumber } };
    case 'nextTurn': {
      if (state.players.length === 0) return state;
      const idx = state.players.findIndex((p) => p.id === state.turn.activePlayerId);
      const next = state.players[(idx + 1) % state.players.length]!;
      return { ...state, turn: { activePlayerId: next.id, turnNumber: state.turn.turnNumber + 1 } };
    }
    case 'setLayout':
      return { ...state, layout: msg.layout };
    case 'resetGame':
      return {
        ...state,
        players: state.players.map((p) => ({ ...p, lore: 0, inkAvailable: 0 })),
        turn: { activePlayerId: state.players[0]?.id ?? '', turnNumber: 0 },
      };
    default: {
      const _exhaustive: never = msg;
      return state;
    }
  }
}
