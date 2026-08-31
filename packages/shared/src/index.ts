// Shared data contracts synced between server and peers. Server is the authority for room state.
// Mirrors the contracts sketched in ProjectPlan.txt §3.
import { z } from 'zod';

export const MAX_PLAYERS = 4; // v1 locks gameplay to 2; state is designed for up to 4.
export const LORE_TO_WIN = 20;
export const LORE_MAX = 40;
export const INK_MAX = 30;

export const PlayerSlotSchema = z.object({
  id: z.string(),
  name: z.string(),
  lore: z.number().int().min(0).default(0),
  inkAvailable: z.number().int().min(0).default(0),
  videoTrackId: z.string().optional(),
  faceTrackId: z.string().optional(),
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
  // Per-WebSocket capability used to mint a LiveKit token. The server binds it to this admitted
  // socket's room + identity and revokes it when the socket closes, so the public token endpoint
  // cannot be used to bypass room capacity or impersonate another participant.
  z.object({ type: z.literal('admitted'), ticket: z.string().min(32).max(128) }),
  z.object({ type: z.literal('state'), state: RoomStateSchema }),
  z.object({ type: z.literal('error'), message: z.string() }),
]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;
