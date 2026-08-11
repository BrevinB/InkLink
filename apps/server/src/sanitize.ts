// Display-name hygiene shared by every ingestion path (REST token mint, ws upgrade query, and
// post-connect ws `join` messages) — all three must agree or one becomes a bypass.
export const NAME_MAX = 24;

/** Trim, cap length, and strip control chars from a user-supplied display name. */
export function cleanName(raw: string | undefined): string {
  // eslint-disable-next-line no-control-regex
  return (raw ?? '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, NAME_MAX) || 'Player';
}
