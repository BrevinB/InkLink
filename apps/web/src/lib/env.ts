// The API and WebSocket are served from the same origin as the page: one Worker in production, and
// Vite's proxy to `wrangler dev` locally.
export const WS_URL = window.location.origin.replace(/^http/, 'ws');
