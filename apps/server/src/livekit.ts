// LiveKit token minting — isolated so any SDK API drift is contained to this file.
import { AccessToken } from 'livekit-server-sdk';
import type { Env } from './env.js';

export interface LiveKitConfig {
  url: string;
  apiKey: string;
  apiSecret: string;
}

/**
 * Null when video can't be offered safely. The well-known `livekit-server --dev` key pair lets
 * anyone forge tokens, so it is only ever a fallback for requests made to this machine.
 */
export function livekitConfig(env: Env, hostname: string): LiveKitConfig | null {
  const { LIVEKIT_URL: url, LIVEKIT_API_KEY: apiKey, LIVEKIT_API_SECRET: apiSecret } = env;
  const isLocal = hostname === 'localhost' || hostname === '127.0.0.1';
  if (!url && !apiKey && !apiSecret && isLocal) {
    return { url: 'ws://localhost:7880', apiKey: 'devkey', apiSecret: 'secret' };
  }
  if (!url || !apiKey || !apiSecret) return null;
  if (!isLocal && (!url.startsWith('wss://') || apiKey === 'devkey')) return null;
  return { url, apiKey, apiSecret };
}

/** Mint a join token granting publish+subscribe in a specific room. */
export async function mintToken(
  config: LiveKitConfig,
  roomId: string,
  identity: string,
  name: string,
): Promise<string> {
  const at = new AccessToken(config.apiKey, config.apiSecret, { identity, name, ttl: '2h' });
  at.addGrant({
    roomJoin: true,
    room: roomId,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
  });
  return at.toJwt(); // async since livekit-server-sdk v2
}
