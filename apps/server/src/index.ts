// InkLink room/state server: REST (room create + LiveKit token) and a WebSocket per client for
// room-state sync. Media goes over LiveKit; this server is the authority for names/lore/turn/layout.
import { randomBytes } from 'node:crypto';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import rateLimit from '@fastify/rate-limit';
import { ClientMessageSchema } from '@inklink/shared';
import { config, usingDevLiveKit } from './config.js';
import { livekitUrl, mintToken } from './livekit.js';
import { RoomManager } from './manager.js';

const ROOM_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'; // no ambiguous chars (0/o/1/l)
function makeRoomId(): string {
  return Array.from(randomBytes(6), (b) => ROOM_ALPHABET[b % ROOM_ALPHABET.length]).join('');
}

import { cleanName } from './sanitize.js';

const ROOM_ID_MAX = 16;
/** Normalize a room id identically everywhere (ws + token mint), so the LiveKit room and the
 *  state room can never diverge on ids longer than the cap. */
function cleanRoomId(raw: string | undefined): string {
  return (raw ?? '').trim().slice(0, ROOM_ID_MAX);
}

const manager = new RoomManager();
// Fly is the single proxy hop in front of this process. Trusting exactly one hop obtains the real
// client IP without accepting an attacker-supplied leftmost X-Forwarded-For value.
const app = Fastify({ logger: true, trustProxy: 1 });

await app.register(cors, { origin: config.corsOrigin });
await app.register(websocket);
// Opt-in per route (global:false) so health checks and websocket upgrades aren't throttled.
await app.register(rateLimit, { global: false });

app.get('/health', async () => ({ ok: true, livekit: livekitUrl, devLiveKit: usingDevLiveKit }));

// Create a fresh room and return its id (the client turns this into a shareable URL).
// Rate-limited per IP so nobody can spam empty rooms / exhaust memory.
app.post('/api/rooms', { config: { rateLimit: { max: 15, timeWindow: '1 minute' } } }, async () => {
  let roomId = makeRoomId();
  while (manager.has(roomId)) roomId = makeRoomId();
  manager.ensureRoom(roomId);
  return { roomId };
});

// Lightweight existence/size check for the join page.
app.get<{ Params: { id: string } }>('/api/rooms/:id', async (req) => {
  const { id } = req.params;
  return { roomId: id, exists: manager.has(id), playerCount: manager.playerCount(id) };
});

// Mint a LiveKit join token. Auto-creates the room so shared links always work.
// Rate-limited per IP: token minting is what consumes the LiveKit quota, so cap the burst.
app.post<{
  Params: { id: string };
  Body: { identity?: string; name?: string; ticket?: string };
}>(
  '/api/rooms/:id/token',
  { config: { rateLimit: { max: 40, timeWindow: '1 minute' } } },
  async (req, reply) => {
    const id = cleanRoomId(req.params.id);
    const identity = (req.body?.identity ?? '').trim().slice(0, 64);
    const name = cleanName(req.body?.name);
    const ticket = (req.body?.ticket ?? '').trim();
    if (!id || !identity || !ticket) {
      return reply.code(400).send({ error: 'roomId, identity, and admission ticket required' });
    }
    if (!manager.canMintToken(id, identity, ticket)) {
      return reply.code(403).send({ error: 'Join the room before requesting a video token' });
    }
    const token = await mintToken(id, identity, name);
    return { roomId: id, identity, token, url: livekitUrl };
  },
);

// One WebSocket per client tab. Query: roomId, identity, name.
app.get<{ Querystring: { roomId?: string; identity?: string; name?: string } }>(
  '/ws',
  { websocket: true },
  (socket, req) => {
    const roomId = cleanRoomId(req.query.roomId);
    const identity = (req.query.identity ?? '').trim().slice(0, 64);
    const name = cleanName(req.query.name);
    if (!roomId || !identity) {
      socket.close(1008, 'roomId and identity required');
      return;
    }

    const ticket = randomBytes(32).toString('base64url');
    const admitted = manager.join(roomId, socket, identity, name, ticket);
    if (!admitted) {
      socket.close(1008, 'room full');
      return;
    }
    socket.send(JSON.stringify({ type: 'admitted', ticket }));

    // Per-socket flood guard: counters/turn changes are infrequent, so cap to ~30 msgs/sec and
    // drop the overflow (a malicious or buggy client can't spam the room's shared state).
    let windowStart = 0;
    let inWindow = 0;
    socket.on('message', (raw: Buffer) => {
      const now = Date.now();
      if (now - windowStart > 1000) {
        windowStart = now;
        inWindow = 0;
      }
      if (++inWindow > 30) return;
      if (raw.length > 4096) return; // no oversized payloads
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw.toString());
      } catch {
        return;
      }
      const result = ClientMessageSchema.safeParse(parsed);
      if (!result.success) return;
      manager.message(roomId, identity, result.data);
    });

    socket.on('close', () => manager.leave(roomId, socket));
    socket.on('error', () => manager.leave(roomId, socket));
  },
);

// Periodically reclaim empty rooms and long-disconnected players. The 90s grace lets a refresh or
// brief network drop reconnect without losing the room or a player's lore/ink. unref so the timer
// never keeps the process alive on its own.
setInterval(() => manager.sweep(90_000), 30_000).unref();

// Prod-safety gates: the well-known dev LiveKit key pair means anyone can forge tokens, and an
// unset CORS_ORIGIN reflects every origin (any site could mint tokens against the LiveKit quota).
const isProd = process.env.NODE_ENV === 'production';
if (isProd && usingDevLiveKit) {
  app.log.error(
    'Refusing to start: NODE_ENV=production with the public LiveKit dev key/secret. ' +
      'Set LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET.',
  );
  process.exit(1);
}
if (isProd && !process.env.CORS_ORIGIN) {
  app.log.error('Refusing to start: CORS_ORIGIN must be set to the deployed web origin.');
  process.exit(1);
}
if (isProd && !livekitUrl.startsWith('wss://')) {
  app.log.error('Refusing to start: production LIVEKIT_URL must use wss://.');
  process.exit(1);
}

try {
  await app.listen({ port: config.port, host: config.host });
  app.log.info(
    `InkLink server on :${config.port} · LiveKit ${livekitUrl}${usingDevLiveKit ? ' (dev key — run `livekit-server --dev`)' : ''}`,
  );
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
