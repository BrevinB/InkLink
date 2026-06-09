// Server base URL (REST + WebSocket). Override with VITE_SERVER_URL for non-local deploys.
export const SERVER_URL = (import.meta.env.VITE_SERVER_URL ?? 'http://localhost:3001').replace(
  /\/$/,
  '',
);
export const WS_URL = SERVER_URL.replace(/^http/, 'ws');
