// Server config. Defaults target a local `livekit-server --dev` instance (well-known dev
// key/secret) so `npm run dev` works with zero signup. For production set LIVEKIT_URL +
// LIVEKIT_API_KEY + LIVEKIT_API_SECRET to your LiveKit Cloud project (free tier is fine).
export const config = {
  port: Number(process.env.PORT ?? 3001),
  host: process.env.HOST ?? '0.0.0.0',
  /** Origin(s) allowed by CORS. `true` reflects the request origin (dev convenience). */
  corsOrigin: process.env.CORS_ORIGIN ?? true,
  livekit: {
    url: process.env.LIVEKIT_URL ?? 'ws://localhost:7880',
    apiKey: process.env.LIVEKIT_API_KEY ?? 'devkey',
    apiSecret: process.env.LIVEKIT_API_SECRET ?? 'secret',
  },
} as const;

export const usingDevLiveKit =
  config.livekit.apiKey === 'devkey' && config.livekit.apiSecret === 'secret';
