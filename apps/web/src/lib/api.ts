import {
  type MediaRequest,
  type PublishResponse,
  PublishResponseSchema,
  type PullResponse,
  PullResponseSchema,
} from '@inklink/shared';

export interface RoomInfo {
  roomId: string;
  exists: boolean;
  playerCount: number;
}

export async function createRoom(): Promise<string> {
  const res = await fetch('/api/rooms', { method: 'POST' });
  if (!res.ok) throw new Error(`Failed to create room (${res.status})`);
  return (await res.json()).roomId as string;
}

export async function getRoomInfo(roomId: string): Promise<RoomInfo> {
  const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}`);
  if (!res.ok) throw new Error(`Failed to look up room (${res.status})`);
  return res.json();
}

type Body<A extends MediaRequest['action']> = Omit<
  Extract<MediaRequest, { action: A }>,
  'action' | 'identity' | 'ticket'
>;

export interface MediaApi {
  publish(body: Body<'publish'>): Promise<PublishResponse>;
  announce(body: Body<'announce'>): Promise<void>;
  pull(body: Body<'pull'>): Promise<PullResponse>;
  answer(body: Body<'answer'>): Promise<void>;
  close(body: Body<'close'>): Promise<void>;
}

/** Video signalling for one player. `getTicket` is read per call, since a reconnect replaces it. */
export function mediaApi(
  roomId: string,
  identity: string,
  getTicket: () => string | null,
): MediaApi {
  async function call(action: string, body: object): Promise<unknown> {
    const ticket = getTicket();
    if (!ticket) throw new Error('Waiting to rejoin the room');
    const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/media/${action}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, identity, ticket }),
    });
    const data: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const error = (data as { error?: string } | null)?.error;
      throw new Error(error ?? `Video request failed (${res.status})`);
    }
    return data;
  }
  return {
    publish: async (body) => PublishResponseSchema.parse(await call('publish', body)),
    announce: async (body) => void (await call('announce', body)),
    pull: async (body) => PullResponseSchema.parse(await call('pull', body)),
    answer: async (body) => void (await call('answer', body)),
    close: async (body) => void (await call('close', body)),
  };
}
