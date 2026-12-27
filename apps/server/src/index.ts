// InkLink Worker: REST (room create/lookup + LiveKit token) and the WebSocket upgrade, each routed
// to the room's Durable Object. The web client is served from the same origin as static assets, so
// there is no CORS; media goes over LiveKit.
import { z } from 'zod';
import type { Env } from './env.js';
import { livekitConfig, mintToken } from './livekit.js';
import { rejectSocket } from './room.js';
import { cleanName } from './sanitize.js';

export { Room } from './room.js';

const ROOM_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'; // no ambiguous chars (0/o/1/l)
function makeRoomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (b) => ROOM_ALPHABET[b % ROOM_ALPHABET.length]).join('');
}

/** Normalize ids identically everywhere (ws + token mint), so the LiveKit room and the state room
 *  can never diverge on ids longer than the cap. */
const cleanRoomId = (raw: string | null) => (raw ?? '').trim().slice(0, 16);
const cleanIdentity = (raw: string | null | undefined) => (raw ?? '').trim().slice(0, 64);

const TokenRequestSchema = z.object({
  identity: z.string(),
  name: z.string().optional(),
  ticket: z.string(),
});

const roomStub = (env: Env, roomId: string) => env.ROOMS.get(env.ROOMS.idFromName(roomId));

/** Cloudflare sets this header itself, overwriting anything the caller sent. */
async function overLimit(limiter: RateLimit, request: Request): Promise<boolean> {
  const { success } = await limiter.limit({
    key: request.headers.get('cf-connecting-ip') ?? 'unknown',
  });
  return !success;
}

/** Other sites must not be able to drive a visitor's browser into our rooms or LiveKit quota. */
function isCrossOrigin(request: Request, url: URL): boolean {
  const origin = request.headers.get('origin');
  return !!origin && URL.parse(origin)?.host !== url.host;
}

const fail = (status: number, error: string) => Response.json({ error }, { status });

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;
    const livekit = livekitConfig(env, url.hostname);

    if (pathname === '/health') {
      return Response.json(
        { ok: !!livekit, livekit: livekit?.url ?? null },
        { status: livekit ? 200 : 503 },
      );
    }

    if (isCrossOrigin(request, url)) return fail(403, 'Cross-origin requests are not allowed');

    // One WebSocket per client tab. Query: roomId, identity, name.
    if (pathname === '/ws') {
      if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
        return fail(426, 'Expected a WebSocket');
      }
      if (await overLimit(env.CONNECT_LIMIT, request)) return fail(429, 'Too many connections');
      const roomId = cleanRoomId(url.searchParams.get('roomId'));
      const identity = cleanIdentity(url.searchParams.get('identity'));
      if (!roomId || !identity) return rejectSocket('roomId and identity required');
      url.searchParams.set('roomId', roomId);
      url.searchParams.set('identity', identity);
      return roomStub(env, roomId).fetch(new Request(url, request));
    }

    // Create a fresh room and return its id (the client turns this into a shareable URL).
    if (pathname === '/api/rooms' && request.method === 'POST') {
      if (await overLimit(env.CREATE_LIMIT, request)) return fail(429, 'Too many rooms created');
      let roomId = makeRoomId();
      while (!(await roomStub(env, roomId).create(roomId))) roomId = makeRoomId();
      return Response.json({ roomId });
    }

    const match = /^\/api\/rooms\/([^/]+)(\/token)?$/.exec(pathname);
    if (!match) return fail(404, 'Not found');
    let rawId: string;
    try {
      rawId = decodeURIComponent(match[1]!);
    } catch {
      return fail(400, 'Bad room id');
    }
    const roomId = cleanRoomId(rawId);
    if (!roomId) return fail(400, 'Bad room id');

    // Lightweight existence/size check for the join page.
    if (!match[2] && request.method === 'GET') {
      if (await overLimit(env.CONNECT_LIMIT, request)) return fail(429, 'Too many requests');
      return Response.json({ roomId, ...(await roomStub(env, roomId).info()) });
    }

    // Mint a LiveKit join token. This is what consumes the LiveKit quota, so cap the burst.
    if (match[2] && request.method === 'POST') {
      if (await overLimit(env.TOKEN_LIMIT, request)) return fail(429, 'Too many requests');
      const body = TokenRequestSchema.safeParse(await request.json().catch(() => null));
      const identity = cleanIdentity(body.data?.identity);
      const ticket = body.data?.ticket.trim();
      if (!identity || !ticket) return fail(400, 'identity and admission ticket required');
      if (!(await roomStub(env, roomId).canMintToken(identity, ticket))) {
        return fail(403, 'Join the room before requesting a video token');
      }
      if (!livekit) return fail(503, 'Video is not configured');
      const token = await mintToken(livekit, roomId, identity, cleanName(body.data?.name));
      return Response.json({ roomId, identity, token, url: livekit.url });
    }

    return fail(405, 'Method not allowed');
  },
} satisfies ExportedHandler<Env>;
