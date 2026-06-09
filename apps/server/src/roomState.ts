// Pure room-state reducers. The server is the authority for room state (names/lore/turn/layout);
// LiveKit carries media separately, keyed by participant identity. Last-write-wins. These are
// pure functions (new state out) so they're trivially unit-testable.
import {
  type RoomState,
  type PlayerSlot,
  type ClientMessage,
  MAX_PLAYERS,
} from '@inklink/shared';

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
          p.id === msg.playerId ? { ...p, lore: msg.lore } : p,
        ),
      };
    case 'setInk':
      return {
        ...state,
        players: state.players.map((p) =>
          p.id === msg.playerId ? { ...p, inkAvailable: msg.inkAvailable } : p,
        ),
      };
    case 'setTurn':
      return { ...state, turn: { activePlayerId: msg.activePlayerId, turnNumber: msg.turnNumber } };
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
