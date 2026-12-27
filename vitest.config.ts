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
                SFU_APP_ID: 'test-app',
                SFU_APP_SECRET: 'test-secret',
              },
            },
          }),
        ],
        test: { name: 'server', include: ['apps/server/**/*.test.ts'] },
      },
    ],
  },
});
