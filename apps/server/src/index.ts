// InkLink Worker: REST (room create/lookup + video signalling) and the WebSocket upgrade, each
// routed to the room's Durable Object. The web client is served from the same origin as static
// assets, so there is no CORS. Video itself flows between browsers and Cloudflare's SFU, not here.
import type { Env } from './env.js';
import { handleMedia } from './media.js';
import { rejectSocket } from './room.js';
import { sfuConfig, SfuError } from './sfu.js';

export { Room } from './room.js';

const ROOM_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'; // no ambiguous chars (0/o/1/l)
function makeRoomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (b) => ROOM_ALPHABET[b % ROOM_ALPHABET.length]).join('');
}

/** Normalize ids identically everywhere, so every route reaches the same room. */
const cleanRoomId = (raw: string | null) => (raw ?? '').trim().slice(0, 16);
const cleanIdentity = (raw: string | null | undefined) => (raw ?? '').trim().slice(0, 64);

const roomStub = (env: Env, roomId: string) => env.ROOMS.get(env.ROOMS.idFromName(roomId));

/** Cloudflare sets this header itself, overwriting anything the caller sent. */
async function overLimit(limiter: RateLimit, request: Request): Promise<boolean> {
  const { success } = await limiter.limit({
    key: request.headers.get('cf-connecting-ip') ?? 'unknown',
  });
  return !success;
}

/** Other sites must not be able to drive a visitor's browser into our rooms or video quota. */
function isCrossOrigin(request: Request, url: URL): boolean {
  const origin = request.headers.get('origin');
  return !!origin && URL.parse(origin)?.host !== url.host;
}

const fail = (status: number, error: string) => Response.json({ error }, { status });

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;
    const sfu = sfuConfig(env, url.hostname);

    if (pathname === '/health') {
      return Response.json(
        { ok: !!sfu, video: sfu ? 'configured' : 'missing SFU_APP_ID / SFU_APP_SECRET' },
        { status: sfu ? 200 : 503 },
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

    const match = /^\/api\/rooms\/([^/]+)(?:\/media\/([a-z]+))?$/.exec(pathname);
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

    if (match[2] && request.method === 'POST') {
      if (await overLimit(env.MEDIA_LIMIT, request)) return fail(429, 'Too many requests');
      if (!sfu) return fail(503, 'Video is not configured');
      const body = await request.json().catch(() => null);
      try {
        return await handleMedia(match[2], body, sfu, roomStub(env, roomId));
      } catch (err) {
        console.error('media', match[2], err);
        const upstream = err instanceof SfuError || (err as Error)?.name === 'TimeoutError';
        return fail(upstream ? 502 : 500, 'The video service had a problem');
      }
    }

    return fail(405, 'Method not allowed');
  },
} satisfies ExportedHandler<Env>;
