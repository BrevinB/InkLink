// Cloudflare Realtime SFU client: forwards each player's camera to the others. The app secret stays
// here; browsers only ever exchange SDP through us. A "session" is one browser PeerConnection.
// API: https://developers.cloudflare.com/realtime/sfu/api/
import type { MediaKind } from '@inklink/shared';
import { z } from 'zod';
import type { Env } from './env.js';

export interface SfuConfig {
  /** App-scoped base URL. */
  base: string;
  secret: string;
}

/** Null when video isn't configured. Only this machine may fall back to tools/dev-sfu.mjs. */
export function sfuConfig(env: Env, hostname: string): SfuConfig | null {
  const { SFU_APP_ID: appId, SFU_APP_SECRET: secret } = env;
  if (appId && secret) {
    return { base: `https://rtc.live.cloudflare.com/v1/apps/${appId}`, secret };
  }
  const isLocal = hostname === 'localhost' || hostname === '127.0.0.1';
  return isLocal ? { base: 'http://127.0.0.1:8790/v1/apps/dev', secret: 'dev' } : null;
}

const TrackResultSchema = z.object({
  mid: z.string().nullish(),
  errorCode: z.string().nullish(),
  errorDescription: z.string().nullish(),
});
const ResponseSchema = z.object({
  sessionId: z.string().optional(),
  sessionDescription: z.object({ type: z.string(), sdp: z.string() }).optional(),
  tracks: z.array(TrackResultSchema).optional(),
  errorCode: z.string().nullish(),
  errorDescription: z.string().nullish(),
});

export class SfuError extends Error {}

async function call(sfu: SfuConfig, method: 'POST' | 'PUT', path: string, body?: unknown) {
  const res = await fetch(sfu.base + path, {
    method,
    headers: { authorization: `Bearer ${sfu.secret}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const parsed = ResponseSchema.safeParse(await res.json().catch(() => null));
  if (!res.ok || !parsed.success || parsed.data.errorCode) {
    const { errorCode, errorDescription } = parsed.data ?? {};
    throw new SfuError(`${path}: ${res.status} ${errorCode ?? ''} ${errorDescription ?? ''}`);
  }
  return parsed.data;
}

export async function newSession(sfu: SfuConfig): Promise<string> {
  const { sessionId } = await call(sfu, 'POST', '/sessions/new');
  if (!sessionId) throw new SfuError('sessions/new returned no session');
  return sessionId;
}

/** Offer in, answer out. */
export async function publishTracks(
  sfu: SfuConfig,
  session: string,
  offer: string,
  tracks: { mid: string; kind: MediaKind }[],
): Promise<string> {
  const res = await call(sfu, 'POST', `/sessions/${session}/tracks/new`, {
    sessionDescription: { type: 'offer', sdp: offer },
    tracks: tracks.map(({ mid, kind }) => ({ location: 'local', mid, trackName: kind })),
  });
  const failed = res.tracks?.find((t) => t.errorCode);
  if (failed || !res.sessionDescription) {
    throw new SfuError(`publish failed: ${failed?.errorCode} ${failed?.errorDescription}`);
  }
  return res.sessionDescription.sdp;
}

export interface PullRequest {
  /** The publisher's session. */
  publication: string;
  kind: MediaKind;
  simulcast: boolean;
}

/** The SFU makes the offer here. Tracks fail individually: a null mid means "try again later". */
export async function pullTracks(sfu: SfuConfig, session: string, wanted: PullRequest[]) {
  const res = await call(sfu, 'POST', `/sessions/${session}/tracks/new`, {
    tracks: wanted.map(({ publication, kind, simulcast }) => ({
      location: 'remote',
      sessionId: publication,
      trackName: kind,
      // Always ask for the sharpest layer, since recognition reads cards off this feed. The SFU
      // steps down by itself (layers sort best-first: f, h, q) when a viewer's bandwidth can't cope.
      ...(simulcast && {
        simulcast: {
          preferredRid: 'f',
          priorityOrdering: 'asciibetical',
          ridNotAvailable: 'asciibetical',
        },
      }),
    })),
  });
  return {
    offer: res.sessionDescription?.sdp ?? null,
    mids: wanted.map((_, i) => {
      const track = res.tracks?.[i];
      return track && !track.errorCode ? (track.mid ?? null) : null;
    }),
  };
}

export async function answer(sfu: SfuConfig, session: string, sdp: string): Promise<void> {
  await call(sfu, 'PUT', `/sessions/${session}/renegotiate`, {
    sessionDescription: { type: 'answer', sdp },
  });
}

export async function closeTracks(sfu: SfuConfig, session: string, mids: string[]): Promise<void> {
  await call(sfu, 'PUT', `/sessions/${session}/tracks/close`, {
    tracks: mids.map((mid) => ({ mid })),
    force: true,
  });
}
