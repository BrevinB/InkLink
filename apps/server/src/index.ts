// InkLink room/state server: REST (room create + LiveKit token) and a WebSocket per client for
// room-state sync. Media goes over LiveKit; this server is the authority for names/lore/turn/layout.
import { randomBytes } from 'node:crypto';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import { ClientMessageSchema } from '@inklink/shared';
import { config, usingDevLiveKit } from './config.js';
import { livekitUrl, mintToken } from './livekit.js';
import { RoomManager } from './manager.js';

const ROOM_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'; // no ambiguous chars (0/o/1/l)
function makeRoomId(): string {
  return Array.from(randomBytes(6), (b) => ROOM_ALPHABET[b % ROOM_ALPHABET.length]).join('');
}

const manager = new RoomManager();
const app = Fastify({ logger: true });

await app.register(cors, { origin: config.corsOrigin });
await app.register(websocket);

app.get('/health', async () => ({ ok: true, livekit: livekitUrl, devLiveKit: usingDevLiveKit }));

// Create a fresh room and return its id (the client turns this into a shareable URL).
app.post('/api/rooms', async () => {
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
app.post<{ Params: { id: string }; Body: { identity?: string; name?: string } }>(
  '/api/rooms/:id/token',
  async (req, reply) => {
    const { id } = req.params;
    const identity = (req.body?.identity ?? '').trim();
    const name = (req.body?.name ?? '').trim() || 'Player';
    if (!identity) return reply.code(400).send({ error: 'identity required' });
    // No server-side room needed to mint a token; the ws /ws handler auto-creates on join.
    const token = await mintToken(id, identity, name);
    return { roomId: id, identity, token, url: livekitUrl };
  },
);

// One WebSocket per client tab. Query: roomId, identity, name.
app.get<{ Querystring: { roomId?: string; identity?: string; name?: string } }>(
  '/ws',
  { websocket: true },
  (socket, req) => {
    const roomId = (req.query.roomId ?? '').trim();
    const identity = (req.query.identity ?? '').trim();
    const name = (req.query.name ?? '').trim() || 'Player';
    if (!roomId || !identity) {
      socket.close(1008, 'roomId and identity required');
      return;
    }

    const admitted = manager.join(roomId, socket, identity, name);
    if (!admitted) {
      socket.close(1008, 'room full');
      return;
    }

    socket.on('message', (raw: Buffer) => {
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

try {
  await app.listen({ port: config.port, host: config.host });
  app.log.info(
    `InkLink server on :${config.port} · LiveKit ${livekitUrl}${usingDevLiveKit ? ' (dev key — run `livekit-server --dev`)' : ''}`,
  );
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
