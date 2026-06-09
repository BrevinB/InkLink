// LiveKit token minting — isolated so any SDK API drift is contained to this file.
import { AccessToken } from 'livekit-server-sdk';
import { config } from './config.js';

export const livekitUrl = config.livekit.url;

/** Mint a join token granting publish+subscribe in a specific room. */
export async function mintToken(roomId: string, identity: string, name: string): Promise<string> {
  const at = new AccessToken(config.livekit.apiKey, config.livekit.apiSecret, {
    identity,
    name,
    ttl: '2h',
  });
  at.addGrant({
    roomJoin: true,
    room: roomId,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
  });
  return at.toJwt(); // async since livekit-server-sdk v2
}
