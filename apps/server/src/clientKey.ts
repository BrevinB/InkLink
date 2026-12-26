// Who a request counts against for rate limiting.
import type { FastifyRequest } from 'fastify';

/**
 * Behind Fly every connection arrives from Fly's proxy, so the socket address would put all players
 * in one bucket. Fly sets Fly-Client-IP itself (overwriting anything the caller sent), and the app
 * is only reachable through that proxy. Elsewhere the header is forgeable, so ignore it.
 */
export function clientKey(
  req: Pick<FastifyRequest, 'headers' | 'ip'>,
  onFly = !!process.env.FLY_APP_NAME,
): string {
  const header = req.headers['fly-client-ip'];
  return onFly && typeof header === 'string' && header ? header : req.ip;
}
