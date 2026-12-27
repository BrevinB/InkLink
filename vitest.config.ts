import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'app',
          include: ['packages/**/*.test.ts', 'apps/web/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        // Runs inside workerd, against real Durable Objects and WebSockets.
        plugins: [
          cloudflareTest({
            wrangler: { configPath: './apps/server/wrangler.jsonc' },
            miniflare: {
              bindings: {
                LIVEKIT_URL: 'wss://test.livekit.cloud',
                LIVEKIT_API_KEY: 'test-key',
                LIVEKIT_API_SECRET: 'test-secret-that-is-long-enough-for-hs256',
              },
            },
          }),
        ],
        test: { name: 'server', include: ['apps/server/**/*.test.ts'] },
      },
    ],
  },
});
