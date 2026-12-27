// Video signalling: POST /api/rooms/:id/media/:action. Every call needs the ticket of a live,
// admitted socket, and may only touch SFU sessions that player created.
import { MediaRequestSchema } from '@inklink/shared';
import type { Room } from './room.js';
import { answer, closeTracks, newSession, publishTracks, pullTracks, type SfuConfig } from './sfu.js';

const denied = () => Response.json({ error: 'Join the room before using video' }, { status: 403 });

export async function handleMedia(
  action: string,
  body: unknown,
  sfu: SfuConfig,
  room: DurableObjectStub<Room>,
): Promise<Response> {
  const parsed = MediaRequestSchema.safeParse({ ...(body as object | null), action });
  if (!parsed.success) return Response.json({ error: 'Bad media request' }, { status: 400 });
  const req = parsed.data;
  const { identity, ticket, session } = req;
  if (!(await room.ownsMedia(identity, ticket, session))) return denied();

  /** Reuse the caller's session, or start one and record who owns it. */
  const ensureSession = async () => {
    if (session) return session;
    const created = await newSession(sfu);
    await room.addMediaSession(identity, created);
    return created;
  };

  switch (req.action) {
    case 'publish': {
      const id = await ensureSession();
      return Response.json({ session: id, answer: await publishTracks(sfu, id, req.offer, req.tracks) });
    }
    case 'announce':
      await room.setMedia(identity, { id: req.session, ...req.media });
      return Response.json({});
    case 'pull': {
      // Only what this room is currently publishing, never an arbitrary session id.
      const live = await room.publications();
      const wanted = req.tracks.flatMap(({ publication, kind }) => {
        const media = live.find((m) => m.id === publication && m[kind]);
        return media ? [{ publication, kind, simulcast: kind === 'camera' && media.simulcast }] : [];
      });
      if (wanted.length !== req.tracks.length) {
        return Response.json({ error: 'That feed has ended' }, { status: 409 });
      }
      const id = await ensureSession();
      return Response.json({ session: id, ...(await pullTracks(sfu, id, wanted)) });
    }
    case 'answer':
      await answer(sfu, req.session, req.answer);
      return Response.json({});
    case 'close':
      await closeTracks(sfu, req.session, req.mids);
      return Response.json({});
  }
}
