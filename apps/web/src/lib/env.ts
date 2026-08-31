// Server base URL (REST + WebSocket). A production build with no value would otherwise compile a
// localhost backend into the static bundle and appear healthy until every room action failed.
const configuredServerUrl = import.meta.env.VITE_SERVER_URL?.trim();
if (import.meta.env.PROD && !configuredServerUrl) {
  throw new Error('VITE_SERVER_URL is required for production builds');
}

export const SERVER_URL = (configuredServerUrl || 'http://localhost:3001').replace(/\/$/, '');
export const WS_URL = SERVER_URL.replace(/^http/, 'ws');
