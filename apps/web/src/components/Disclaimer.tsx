// Community Code compliance: persistent, always-visible disclaimer. Do not remove (see CLAUDE.md).
// The donation link is voluntary hosting-support only — it gates nothing and sits with the
// non-affiliation/no-paywall copy to keep the not-for-profit framing explicit.
const SUPPORT_URL = 'https://buymeacoffee.com/inkwellkeeper';

export function Disclaimer() {
  return (
    <p className="px-4 py-2 text-center text-[11px] leading-tight text-ink-300/40">
      InkLink is a fan-made project, <strong className="font-semibold">not affiliated with,
      endorsed, sponsored, or approved by</strong> Disney or Ravensburger. Lorcana and all card
      content are property of their respective owners. Free to use — no paywalls, ever.{' '}
      <a
        href={SUPPORT_URL}
        target="_blank"
        rel="noreferrer"
        className="whitespace-nowrap text-ink-300/60 underline decoration-dotted underline-offset-2 hover:text-ink-300"
      >
        ☕ Chip in for hosting
      </a>{' '}
      (optional — covers server costs, never unlocks anything).
    </p>
  );
}
