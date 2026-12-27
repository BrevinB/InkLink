import type { Room } from './room.js';

export interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  CREATE_LIMIT: RateLimit;
  MEDIA_LIMIT: RateLimit;
  CONNECT_LIMIT: RateLimit;
  SFU_APP_ID?: string;
  SFU_APP_SECRET?: string;
}
