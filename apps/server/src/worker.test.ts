// End-to-end over the real Worker: HTTP + WebSockets into Durable Objects.
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { env as rawEnv, exports } from 'cloudflare:workers';
import type { RoomState, ServerMessage } from '@inklink/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from './env.js';
import { EMPTY_ROOM_MS, MAX_SOCKETS_PER_ROOM, PLAYER_GRACE_MS } from './room.js';
import { sfuConfig } from './sfu.js';

const env = rawEnv as unknown as Env;
const worker = (exports as unknown as { default: Fetcher }).default;
const ORIGIN = 'https://inklink.test';
let nextIp = 0;
const freshIp = () => `10.0.${nextIp >> 8}.${nextIp++ & 255}`;
let nextRoom = 0;
const newRoom = () => `room${nextRoom++}`;
const stubFor = (roomId: string) => env.ROOMS.get(env.ROOMS.idFromName(roomId));

async function connect(roomId: string, identity: string, name = identity) {
  const query = new URLSearchParams({ roomId, identity, name });
  const res = await worker.fetch(`${ORIGIN}/ws?${query}`, {
    headers: { upgrade: 'websocket', origin: ORIGIN, 'cf-connecting-ip': freshIp() },
  });
  const ws = res.webSocket!;
  const seen: ServerMessage[] = [];
  const client = {
    ws,
    seen,
    closeCode: 0,
    send: (msg: unknown) => ws.send(JSON.stringify(msg)),
    state: () => seen.findLast((m) => m.type === 'state')?.state as RoomState,
    ticket: () => seen.flatMap((m) => (m.type === 'admitted' ? [m.ticket] : []))[0],
    player: (id: string) => client.state()?.players.find((p) => p.id === id),
  };
  ws.addEventListener('message', (e) => void seen.push(JSON.parse(e.data as string)));
  ws.addEventListener('close', (e) => void (client.closeCode = e.code));
  ws.accept();
  await vi.waitFor(() => expect(client.ticket() ?? client.closeCode).toBeTruthy());
  return client;
}

const post = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
  worker.fetch(ORIGIN + path, {
    method: 'POST',
    headers: { 'cf-connecting-ip': freshIp(), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const info = async (roomId: string) =>
  (await worker.fetch(`${ORIGIN}/api/rooms/${roomId}`)).json<{
    exists: boolean;
    playerCount: number;
  }>();

/** Shift every stored timestamp into the past, then run the room's alarm. */
async function elapse(roomId: string, ms: number) {
  const stub = stubFor(roomId);
  await runInDurableObject(stub, (_room, ctx) => {
    const room = ctx.storage.kv.get<any>('room'); // private storage shape
    room.emptySince -= ms;
    for (const id of Object.keys(room.disconnectedAt)) room.disconnectedAt[id] -= ms;
    ctx.storage.kv.put('room', room);
  });
  expect(await runDurableObjectAlarm(stub)).toBe(true);
}

const waitOffline = (roomId: string, id: string) =>
  vi.waitFor(() =>
    runInDurableObject(stubFor(roomId), (_room, ctx) =>
      expect(ctx.storage.kv.get<any>('room').disconnectedAt).toHaveProperty(id),
    ),
  );

describe('rooms', () => {
  it('creates a room that the join page can find before anyone connects', async () => {
    const { roomId } = await (await post('/api/rooms')).json<{ roomId: string }>();
    expect(roomId).toMatch(/^[a-z2-9]{6}$/);
    expect(await info(roomId)).toMatchObject({ exists: true, playerCount: 0 });
    expect((await info('typo')).exists).toBe(false);
  });

  it('syncs state between players', async () => {
    const id = newRoom();
    const ann = await connect(id, 'a', 'Ann');
    const bob = await connect(id, 'b', 'Bob');
    await vi.waitFor(() => expect(ann.state().players.map((p) => p.name)).toEqual(['Ann', 'Bob']));
    ann.send({ type: 'adjustLore', playerId: 'a', delta: 5 });
    await vi.waitFor(() => expect(bob.player('a')?.lore).toBe(5));
  });

  it('keeps the game and the connections when the object is evicted', async () => {
    const id = newRoom();
    const ann = await connect(id, 'a');
    const bob = await connect(id, 'b');
    ann.send({ type: 'adjustLore', playerId: 'a', delta: 7 });
    await vi.waitFor(() => expect(bob.player('a')?.lore).toBe(7));
    await evictDurableObject(stubFor(id));
    bob.send({ type: 'adjustLore', playerId: 'a', delta: 1 });
    await vi.waitFor(() => expect(ann.player('a')?.lore).toBe(8));
  });

  it('keeps the game across a restart that drops every connection (a deploy)', async () => {
    const id = newRoom();
    const ann = await connect(id, 'a');
    ann.send({ type: 'adjustLore', playerId: 'a', delta: 7 });
    await vi.waitFor(() => expect(ann.player('a')?.lore).toBe(7));
    await evictDurableObject(stubFor(id), { webSockets: 'close' });
    const back = await connect(id, 'a');
    expect(back.player('a')?.lore).toBe(7);
  });

  it('frees a seat after the grace period, but only while others are playing', async () => {
    const id = newRoom();
    const ann = await connect(id, 'a');
    const bob = await connect(id, 'b');
    bob.ws.close(1000);
    await waitOffline(id, 'b');
    await elapse(id, PLAYER_GRACE_MS / 2);
    expect((await info(id)).playerCount).toBe(2);
    await elapse(id, PLAYER_GRACE_MS);
    await vi.waitFor(() => expect(ann.state().players.map((p) => p.id)).toEqual(['a']));
  });

  it('keeps an empty room through a break, then deletes it', async () => {
    const id = newRoom();
    const ann = await connect(id, 'a');
    ann.ws.close(1000);
    await waitOffline(id, 'a');
    await elapse(id, EMPTY_ROOM_MS / 2);
    expect(await info(id)).toMatchObject({ exists: true, playerCount: 1 });
    await elapse(id, EMPTY_ROOM_MS);
    expect((await info(id)).exists).toBe(false);
  });

  it('keeps a player while another of their tabs is connected', async () => {
    const id = newRoom();
    const tab1 = await connect(id, 'a');
    const bob = await connect(id, 'b');
    await connect(id, 'a');
    tab1.ws.close(1000);
    bob.ws.close(1000);
    await waitOffline(id, 'b');
    await elapse(id, PLAYER_GRACE_MS);
    expect((await info(id)).playerCount).toBe(1); // Ann stays via tab 2; Bob is gone
  });

  it('rejects a 5th player but lets an existing one rejoin', async () => {
    const id = newRoom();
    for (const p of ['a', 'b', 'c', 'd']) await connect(id, p);
    const fifth = await connect(id, 'e');
    await vi.waitFor(() => expect(fifth.closeCode).toBe(1008));
    expect(fifth.seen).toMatchObject([{ type: 'error', message: expect.stringContaining('full') }]);
    expect((await connect(id, 'a')).ticket()).toBeTruthy();
    expect((await info(id)).playerCount).toBe(4);
  });

  it('caps sockets per room (broadcast-storm guard)', async () => {
    const id = newRoom();
    for (let i = 0; i < MAX_SOCKETS_PER_ROOM; i++) await connect(id, 'a');
    const overflow = await connect(id, 'a');
    await vi.waitFor(() => expect(overflow.closeCode).toBe(1008));
  });

  it('sanitizes names from both the upgrade and later join messages', async () => {
    const id = newRoom();
    const ann = await connect(id, 'a', '\x00\x01evil' + 'x'.repeat(60));
    expect(ann.player('a')?.name).toBe('evil' + 'x'.repeat(20));
    ann.send({ type: 'join', name: '\x07Ann' });
    await vi.waitFor(() => expect(ann.player('a')?.name).toBe('Ann'));
  });

  it('drops malformed messages and floods', async () => {
    const id = newRoom();
    const ann = await connect(id, 'a');
    ann.ws.send('not json');
    for (let i = 0; i < 100; i++) ann.send({ type: 'adjustLore', playerId: 'a', delta: 1 });
    const bob = await connect(id, 'b');
    const lore = bob.player('a')!.lore;
    expect(lore).toBeGreaterThan(0);
    expect(lore).toBeLessThan(40); // 100 would have hit the 40 cap
  });
});

describe('video', () => {
  const calls: { path: string; auth: string | null; body: any }[] = [];
  let sessions = 0;
  beforeEach(() => {
    calls.length = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const req = new Request(input as RequestInfo, init);
      const path = req.url.replace('https://rtc.live.cloudflare.com/v1/apps/test-app', '');
      const text = await req.text();
      const body = text ? JSON.parse(text) : null;
      calls.push({ path, auth: req.headers.get('authorization'), body });
      if (path === '/sessions/new') return Response.json({ sessionId: `sfu${sessions++}` });
      if (!path.endsWith('/tracks/new')) return Response.json({});
      const pulling = body.tracks[0].location === 'remote';
      return Response.json({
        sessionDescription: { type: pulling ? 'offer' : 'answer', sdp: 'sfu-sdp' },
        tracks: body.tracks.map((_: unknown, i: number) => ({ mid: String(i) })),
      });
    });
  });
  afterEach(() => vi.restoreAllMocks());

  const media = async (room: string, action: string, body: object) => {
    const res = await post(`/api/rooms/${room}/media/${action}`, body);
    return { status: res.status, body: await res.json<any>() };
  };
  const auth = (c: Awaited<ReturnType<typeof connect>>, identity: string) => ({
    identity,
    ticket: c.ticket(),
  });
  const camera = { offer: 'sdp', tracks: [{ mid: '0', kind: 'camera' }] };
  const live = { camera: true, mic: false, simulcast: true };

  it("carries one player's camera to another without exposing the secret", async () => {
    const id = newRoom();
    const ann = await connect(id, 'a');
    const bob = await connect(id, 'b');
    const pub = await media(id, 'publish', { ...auth(ann, 'a'), ...camera });
    expect(pub).toMatchObject({ status: 200, body: { answer: 'sfu-sdp' } });
    const session = pub.body.session;
    expect(bob.player('a')?.media).toBeUndefined(); // not until Ann says it's connected
    await media(id, 'announce', { ...auth(ann, 'a'), session, media: live });
    await vi.waitFor(() => expect(bob.player('a')?.media).toEqual({ id: session, ...live }));

    const pull = await media(id, 'pull', {
      ...auth(bob, 'b'),
      tracks: [{ publication: session, kind: 'camera' }],
    });
    expect(pull.body).toMatchObject({ offer: 'sfu-sdp', mids: ['0'] });
    expect(calls.at(-1)!.body.tracks[0]).toMatchObject({
      location: 'remote',
      sessionId: session,
      trackName: 'camera',
      simulcast: { preferredRid: 'f' },
    });
    expect(calls.every((c) => c.auth === 'Bearer test-secret')).toBe(true);
    expect(JSON.stringify([pub.body, pull.body, bob.seen])).not.toContain('test-secret');

    const done = { ...auth(bob, 'b'), session: pull.body.session };
    expect((await media(id, 'answer', { ...done, answer: 'sdp' })).status).toBe(200);
    expect((await media(id, 'close', { ...done, mids: ['0'] })).status).toBe(200);
    ann.ws.close(1000); // left on purpose
    await vi.waitFor(() => expect(bob.player('a')?.media).toBeUndefined());
  });

  it("requires a live ticket, and only allows the caller's own sessions", async () => {
    const id = newRoom();
    const ann = await connect(id, 'a');
    const bob = await connect(id, 'b');
    const { session } = (await media(id, 'publish', { ...auth(ann, 'a'), ...camera })).body;
    calls.length = 0;
    const status = async (action: string, body: object, room = id) =>
      (await media(room, action, body)).status;
    const madeUp = 'x'.repeat(64);
    expect(await status('publish', { identity: 'a', ticket: madeUp, ...camera })).toBe(403);
    expect(await status('publish', { ...auth(ann, 'b'), ...camera })).toBe(403);
    expect(await status('publish', { ...auth(ann, 'a'), ...camera }, newRoom())).toBe(403);
    expect(await status('close', { ...auth(bob, 'b'), session, mids: ['0'] })).toBe(403);
    expect(await status('announce', { ...auth(bob, 'b'), session, media: live })).toBe(403);
    expect(await status('nonsense', auth(ann, 'a'))).toBe(400);
    const ticket = auth(ann, 'a');
    ann.ws.close(1000);
    await waitOffline(id, 'a');
    expect(await status('publish', { ...ticket, ...camera })).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it('only lets players pull feeds from their own room', async () => {
    const [one, two] = [newRoom(), newRoom()];
    const ann = await connect(one, 'a');
    const eve = await connect(two, 'e');
    const { session } = (await media(one, 'publish', { ...auth(ann, 'a'), ...camera })).body;
    await media(one, 'announce', { ...auth(ann, 'a'), session, media: live });
    const tracks = [{ publication: session, kind: 'camera' }];
    expect((await media(two, 'pull', { ...auth(eve, 'e'), tracks })).status).toBe(409);
  });

  it("keeps feeds announced across a reconnect, so a deploy doesn't interrupt video", async () => {
    const id = newRoom();
    const ann = await connect(id, 'a');
    const { session } = (await media(id, 'publish', { ...auth(ann, 'a'), ...camera })).body;
    await media(id, 'announce', { ...auth(ann, 'a'), session, media: live });
    await evictDurableObject(stubFor(id), { webSockets: 'close' });
    const back = await connect(id, 'a');
    expect(back.player('a')?.media?.id).toBe(session);
    expect((await media(id, 'announce', { ...auth(back, 'a'), session, media: live })).status).toBe(200);
  });

  it('only uses the local stand-in on this machine', () => {
    expect(sfuConfig({} as Env, 'localhost')?.base).toContain('127.0.0.1');
    expect(sfuConfig({} as Env, 'inklink.test')).toBeNull();
  });
});

describe('abuse guards', () => {
  it('refuses other sites', async () => {
    const evil = { origin: 'https://evil.example' };
    expect((await post('/api/rooms', undefined, evil)).status).toBe(403);
    const ws = await worker.fetch(`${ORIGIN}/ws?roomId=x&identity=y`, {
      headers: { upgrade: 'websocket', ...evil },
    });
    expect(ws.status).toBe(403);
  });

  it('rate-limits room creation per player, not globally', async () => {
    const headers = { 'cf-connecting-ip': '203.0.113.9' };
    const statuses: number[] = [];
    for (let i = 0; i < 20; i++) statuses.push((await post('/api/rooms', undefined, headers)).status);
    expect(statuses).toContain(429);
    expect((await post('/api/rooms')).status).toBe(200);
  });
});
