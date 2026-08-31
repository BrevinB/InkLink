import { describe, it, expect } from 'vitest';
import { addPlayer, applyMessage, createRoomState, removePlayer } from './roomState.js';
import { MAX_SOCKETS_PER_ROOM, RoomManager, type Socket } from './manager.js';

describe('roomState reducers', () => {
  it('first player becomes the active turn', () => {
    let s = createRoomState('r1');
    s = addPlayer(s, 'a', 'Ann');
    expect(s.players).toHaveLength(1);
    expect(s.turn.activePlayerId).toBe('a');
  });

  it('adding a player is idempotent on identity but updates name', () => {
    let s = addPlayer(createRoomState('r1'), 'a', 'Ann');
    const same = addPlayer(s, 'a', 'Ann');
    expect(same).toBe(s); // unchanged reference
    const renamed = addPlayer(s, 'a', 'Annie');
    expect(renamed.players[0]!.name).toBe('Annie');
    expect(renamed.players).toHaveLength(1);
  });

  it('caps at MAX_PLAYERS (4)', () => {
    let s = createRoomState('r1');
    for (const id of ['a', 'b', 'c', 'd', 'e']) s = addPlayer(s, id, id);
    expect(s.players).toHaveLength(4);
  });

  it('removing the active player reassigns the turn', () => {
    let s = createRoomState('r1');
    s = addPlayer(s, 'a', 'Ann');
    s = addPlayer(s, 'b', 'Bob');
    s = removePlayer(s, 'a');
    expect(s.players.map((p) => p.id)).toEqual(['b']);
    expect(s.turn.activePlayerId).toBe('b');
  });

  it('setLore / setInk / setTurn / setLayout', () => {
    let s = addPlayer(addPlayer(createRoomState('r1'), 'a', 'Ann'), 'b', 'Bob');
    s = applyMessage(s, { type: 'setLore', playerId: 'a', lore: 7 }, 'a');
    s = applyMessage(s, { type: 'setInk', playerId: 'a', inkAvailable: 3 }, 'a');
    s = applyMessage(s, { type: 'setTurn', activePlayerId: 'b', turnNumber: 2 }, 'b');
    s = applyMessage(s, { type: 'setLayout', layout: 'focus' }, 'a');
    expect(s.players[0]).toMatchObject({ lore: 7, inkAvailable: 3 });
    expect(s.turn).toEqual({ activePlayerId: 'b', turnNumber: 2 });
    expect(s.layout).toBe('focus');
  });

  it('adjustLore / adjustInk apply clamped deltas', () => {
    let s = addPlayer(createRoomState('r1'), 'a', 'Ann');
    s = applyMessage(s, { type: 'adjustLore', playerId: 'a', delta: 3 }, 'a');
    s = applyMessage(s, { type: 'adjustLore', playerId: 'a', delta: 2 }, 'a');
    expect(s.players[0]!.lore).toBe(5);
    s = applyMessage(s, { type: 'adjustLore', playerId: 'a', delta: -10 }, 'a');
    expect(s.players[0]!.lore).toBe(0); // clamped at 0
    s = applyMessage(s, { type: 'adjustInk', playerId: 'a', delta: 2 }, 'a');
    expect(s.players[0]!.inkAvailable).toBe(2);
  });

  it('nextTurn advances to the next player and increments the turn number', () => {
    let s = addPlayer(addPlayer(createRoomState('r1'), 'a', 'Ann'), 'b', 'Bob');
    expect(s.turn.activePlayerId).toBe('a');
    s = applyMessage(s, { type: 'nextTurn' }, 'a');
    expect(s.turn).toEqual({ activePlayerId: 'b', turnNumber: 1 });
    s = applyMessage(s, { type: 'nextTurn' }, 'b');
    expect(s.turn).toEqual({ activePlayerId: 'a', turnNumber: 2 }); // wraps around
  });

  it('setTurn ignores a player id that is not in the room', () => {
    let s = addPlayer(createRoomState('r1'), 'a', 'Ann');
    s = applyMessage(s, { type: 'setTurn', activePlayerId: 'ghost', turnNumber: 3 }, 'a');
    expect(s.turn.activePlayerId).toBe('a');
    expect(s.turn.turnNumber).toBe(0);
  });

  it('resetGame zeroes counters and resets the turn', () => {
    let s = addPlayer(addPlayer(createRoomState('r1'), 'a', 'Ann'), 'b', 'Bob');
    s = applyMessage(s, { type: 'setLore', playerId: 'a', lore: 20 }, 'a');
    s = applyMessage(s, { type: 'setTurn', activePlayerId: 'b', turnNumber: 9 }, 'b');
    s = applyMessage(s, { type: 'resetGame' }, 'a');
    expect(s.players.every((p) => p.lore === 0 && p.inkAvailable === 0)).toBe(true);
    expect(s.turn).toEqual({ activePlayerId: 'a', turnNumber: 0 });
  });
});

describe('RoomManager', () => {
  function mockSocket(): Socket & { sent: string[] } {
    const sent: string[] = [];
    return { sent, send: (d: string) => sent.push(d) };
  }

  it('broadcasts state to all sockets on join and message', () => {
    const m = new RoomManager();
    const s1 = mockSocket();
    const s2 = mockSocket();
    m.join('r1', s1, 'a', 'Ann');
    m.join('r1', s2, 'b', 'Bob');
    expect(m.playerCount('r1')).toBe(2);
    // s1 got: its own state snapshot, then a rebroadcast on its join, then s2's join broadcast
    const last1 = JSON.parse(s1.sent.at(-1)!);
    const last2 = JSON.parse(s2.sent.at(-1)!);
    expect(last1.state.players).toHaveLength(2);
    expect(last2.state.players).toHaveLength(2);

    m.message('r1', 'a', { type: 'setLore', playerId: 'a', lore: 5 });
    expect(JSON.parse(s2.sent.at(-1)!).state.players.find((p: any) => p.id === 'a').lore).toBe(5);
  });

  it('keeps the room briefly after the last socket leaves, then sweeps it', () => {
    const m = new RoomManager();
    const s1 = mockSocket();
    m.join('r1', s1, 'a', 'Ann');
    m.leave('r1', s1);
    expect(m.has('r1')).toBe(true); // grace window
    m.sweep(-1); // any empty room is past grace
    expect(m.has('r1')).toBe(false);
  });

  it('retains a player across a brief disconnect so reconnect keeps their lore', () => {
    const m = new RoomManager();
    const s1 = mockSocket();
    m.join('r1', s1, 'a', 'Ann');
    m.message('r1', 'a', { type: 'adjustLore', playerId: 'a', delta: 7 });
    m.leave('r1', s1);
    expect(m.playerCount('r1')).toBe(1); // slot retained
    const s2 = mockSocket();
    m.join('r1', s2, 'a', 'Ann'); // reconnect within grace
    expect(JSON.parse(s2.sent.at(-1)!).state.players.find((p: any) => p.id === 'a').lore).toBe(7);
  });

  it('rejects a 5th player without registering their ghost socket', () => {
    const m = new RoomManager();
    for (const id of ['a', 'b', 'c', 'd']) m.join('r1', mockSocket(), id, id);
    const fifth = mockSocket();
    const admitted = m.join('r1', fifth, 'e', 'Eve');
    expect(admitted).toBe(false);
    expect(m.playerCount('r1')).toBe(4);
    expect(JSON.parse(fifth.sent.at(-1)!).type).toBe('error');
  });

  it('lets an existing player rejoin even at capacity', () => {
    const m = new RoomManager();
    for (const id of ['a', 'b', 'c', 'd']) m.join('r1', mockSocket(), id, id);
    expect(m.join('r1', mockSocket(), 'a', 'Ann')).toBe(true);
    expect(m.playerCount('r1')).toBe(4);
  });

  it('binds media-token admission to a live socket, room, identity, and ticket', () => {
    const m = new RoomManager();
    const socket = mockSocket();
    expect(m.join('r1', socket, 'a', 'Ann', 'ticket-a')).toBe(true);
    expect(m.canMintToken('r1', 'a', 'ticket-a')).toBe(true);
    expect(m.canMintToken('r2', 'a', 'ticket-a')).toBe(false);
    expect(m.canMintToken('r1', 'b', 'ticket-a')).toBe(false);
    expect(m.canMintToken('r1', 'a', 'made-up-ticket')).toBe(false);

    m.leave('r1', socket);
    expect(m.canMintToken('r1', 'a', 'ticket-a')).toBe(false);
  });

  it('sweep reclaims never-joined rooms but keeps occupied ones', () => {
    const m = new RoomManager();
    m.ensureRoom('ghost'); // REST-created, no socket ever connects
    m.join('live', mockSocket(), 'a', 'Ann');
    m.sweep(-1); // any room empty of sockets is "old enough"
    expect(m.has('ghost')).toBe(false);
    expect(m.has('live')).toBe(true);
  });

  it('caps sockets per room even when identities already exist (broadcast-storm guard)', () => {
    const m = new RoomManager();
    for (let i = 0; i < MAX_SOCKETS_PER_ROOM; i++) {
      expect(m.join('r1', mockSocket(), 'a', 'Ann')).toBe(true); // one identity, many tabs
    }
    const overflow = mockSocket();
    expect(m.join('r1', overflow, 'a', 'Ann')).toBe(false);
    expect(JSON.parse(overflow.sent.at(-1)!).type).toBe('error');
    // Freed slots become usable again after a leave.
    const rooms = m as unknown as { rooms: Map<string, { sockets: Map<Socket, string> }> };
    const anySocket = [...rooms.rooms.get('r1')!.sockets.keys()][0]!;
    m.leave('r1', anySocket);
    expect(m.join('r1', mockSocket(), 'a', 'Ann')).toBe(true);
  });

  it('sanitizes names arriving via post-connect ws join messages', () => {
    const m = new RoomManager();
    const s1 = mockSocket();
    m.join('r1', s1, 'a', 'Ann');
    m.message('r1', 'a', { type: 'join', name: '\x00\x01evil' + 'x'.repeat(60) });
    const state = JSON.parse(s1.sent.at(-1)!).state;
    const name = state.players.find((p: any) => p.id === 'a').name;
    expect(name.length).toBeLessThanOrEqual(24);
    expect(name).not.toMatch(/[\x00-\x1f\x7f]/); // eslint-disable-line no-control-regex
  });

  it('keeps a player while another tab of theirs is still connected', () => {
    const m = new RoomManager();
    const tab1 = mockSocket();
    const tab2 = mockSocket();
    m.join('r1', tab1, 'a', 'Ann');
    m.join('r1', tab2, 'a', 'Ann');
    expect(m.playerCount('r1')).toBe(1);
    m.leave('r1', tab1);
    expect(m.playerCount('r1')).toBe(1); // still here via tab2
    m.leave('r1', tab2);
    m.sweep(-1);
    expect(m.has('r1')).toBe(false);
  });
});
