// Shared data contracts synced between server and peers. Server is the authority for room state.
// Mirrors the contracts sketched in ProjectPlan.txt §3.
import { z } from 'zod';

export const MAX_PLAYERS = 4; // v1 locks gameplay to 2; state is designed for up to 4.
export const LORE_TO_WIN = 20;
export const LORE_MAX = 40;
export const INK_MAX = 30;

/** What a player is sending. Each is one track of their publishing session on the video service. */
export const MediaKindSchema = z.enum(['camera', 'mic']);
export type MediaKind = z.infer<typeof MediaKindSchema>;

export const PlayerMediaSchema = z.object({
  /** Changes whenever the player reconnects their video, telling viewers to subscribe afresh. */
  id: z.string(),
  camera: z.boolean(),
  mic: z.boolean(),
  simulcast: z.boolean(),
});
export type PlayerMedia = z.infer<typeof PlayerMediaSchema>;

export const PlayerSlotSchema = z.object({
  id: z.string(),
  name: z.string(),
  lore: z.number().int().min(0).default(0),
  inkAvailable: z.number().int().min(0).default(0),
  media: PlayerMediaSchema.optional(),
});
export type PlayerSlot = z.infer<typeof PlayerSlotSchema>;

export const RoomLayoutSchema = z.enum(['grid', 'focus']);
export type RoomLayout = z.infer<typeof RoomLayoutSchema>;

export const TurnStateSchema = z.object({
  activePlayerId: z.string(),
  turnNumber: z.number().int().min(0).default(0),
});
export type TurnState = z.infer<typeof TurnStateSchema>;

export const RoomStateSchema = z.object({
  roomId: z.string(),
  players: z.array(PlayerSlotSchema).max(MAX_PLAYERS),
  turn: TurnStateSchema,
  layout: RoomLayoutSchema.default('grid'),
});
export type RoomState = z.infer<typeof RoomStateSchema>;

// Identify result (computed client-side; no network round-trip for the match itself).
export const IdentifyAlternateSchema = z.object({
  cardId: z.string(),
  confidence: z.number().min(0).max(1),
});
export const IdentifyResultSchema = z.object({
  cardId: z.string(),
  name: z.string(),
  confidence: z.number().min(0).max(1),
  imageUrl: z.string(),
  /** When top candidates are close, surface these instead of guessing. */
  alternates: z.array(IdentifyAlternateSchema).default([]),
  /** How the match was reached: collector-number > ORB features > pHash > name OCR > manual. */
  source: z.enum(['number', 'orb', 'phash', 'name', 'manual']).optional(),
});
export type IdentifyResult = z.infer<typeof IdentifyResultSchema>;

// Server <-> client realtime messages (counters / turn / layout). Last-write-wins.
export const ClientMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('join'), name: z.string().max(64) }),
  z.object({ type: z.literal('setLore'), playerId: z.string(), lore: z.number().int().min(0) }),
  z.object({ type: z.literal('adjustLore'), playerId: z.string(), delta: z.number().int() }),
  z.object({ type: z.literal('setInk'), playerId: z.string(), inkAvailable: z.number().int().min(0) }),
  z.object({ type: z.literal('adjustInk'), playerId: z.string(), delta: z.number().int() }),
  z.object({ type: z.literal('setTurn'), activePlayerId: z.string(), turnNumber: z.number().int().min(0) }),
  z.object({ type: z.literal('nextTurn') }),
  z.object({ type: z.literal('setLayout'), layout: RoomLayoutSchema }),
  z.object({ type: z.literal('resetGame') }),
]);
export type ClientMessage = z.infer<typeof ClientMessageSchema>;

export const ServerMessageSchema = z.discriminatedUnion('type', [
  // Per-WebSocket capability that authorizes video requests. The server binds it to this admitted
  // socket's room + identity and revokes it when the socket closes, so the public media endpoint
  // cannot be used to bypass room capacity or impersonate another participant.
  z.object({ type: z.literal('admitted'), ticket: z.string().min(32).max(128) }),
  z.object({ type: z.literal('state'), state: RoomStateSchema }),
  z.object({ type: z.literal('error'), message: z.string() }),
]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;

// Video signalling, POST /api/rooms/:id/media/:action. SDP is opaque to us; just bound its size.
const sdp = z.string().min(1).max(200_000);
const mid = z.string().min(1).max(32);
const session = z.string().min(1).max(128);
const auth = { identity: z.string().min(1).max(64), ticket: z.string().min(32).max(128) };
const MAX_TRACKS = 2 * MAX_PLAYERS;

export const MediaRequestSchema = z.discriminatedUnion('action', [
  /** Send camera/mic. Omit `session` to open a new one. */
  z.object({
    ...auth,
    action: z.literal('publish'),
    session: session.optional(),
    offer: sdp,
    tracks: z.array(z.object({ mid, kind: MediaKindSchema })).min(1).max(2),
  }),
  /** Tell the room a publishing session is up and what it carries. */
  z.object({
    ...auth,
    action: z.literal('announce'),
    session,
    media: PlayerMediaSchema.omit({ id: true }),
  }),
  /** Receive other players' tracks. Omit `session` to open a new one. */
  z.object({
    ...auth,
    action: z.literal('pull'),
    session: session.optional(),
    tracks: z.array(z.object({ publication: session, kind: MediaKindSchema })).min(1).max(MAX_TRACKS),
  }),
  z.object({ ...auth, action: z.literal('answer'), session, answer: sdp }),
  z.object({ ...auth, action: z.literal('close'), session, mids: z.array(mid).min(1).max(MAX_TRACKS) }),
]);
export type MediaRequest = z.infer<typeof MediaRequestSchema>;

export const PublishResponseSchema = z.object({ session: z.string(), answer: z.string() });
export type PublishResponse = z.infer<typeof PublishResponseSchema>;
export const PullResponseSchema = z.object({
  session: z.string(),
  offer: z.string().nullable(),
  /** One per requested track; null means it wasn't available yet. */
  mids: z.array(z.string().nullable()),
});
export type PullResponse = z.infer<typeof PullResponseSchema>;
