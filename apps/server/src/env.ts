import type { Room } from './room.js';

export interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  CREATE_LIMIT: RateLimit;
  TOKEN_LIMIT: RateLimit;
  CONNECT_LIMIT: RateLimit;
  LIVEKIT_URL?: string;
  LIVEKIT_API_KEY?: string;
  LIVEKIT_API_SECRET?: string;
}
