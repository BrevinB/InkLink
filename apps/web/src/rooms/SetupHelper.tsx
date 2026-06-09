// First-run camera setup guide. Good overhead framing + lighting is what makes click-to-identify
// reliable, so we nudge players once (re-openable from the header).
export const SETUP_SEEN_KEY = 'inklink.setupSeen';

const TIPS = [
  ['Mount the camera overhead', 'Point it straight down at your playmat so cards aren’t skewed. A phone on a clip or stand works great.'],
  ['Light it evenly', 'Bright, even light with no harsh glare. Foils and Enchanted cards reflect — angle lights to avoid hot spots.'],
  ['Fill the frame', 'Frame just your play area so each card is as large as possible — small cards are harder to read.'],
  ['Click any card to identify', 'Click a card in any feed (yours or a peer’s) to pop it up in high-res. If it’s unsure, pick from the suggestions.'],
];

export function SetupHelper({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-40 grid place-items-center bg-ink-950/80 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Camera setup tips"
    >
      <div
        className="w-full max-w-md rounded-2xl bg-ink-900 p-6 ring-1 ring-ink-700/60"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="mb-1 text-lg font-semibold text-white">Set up your table</h2>
        <p className="mb-4 text-sm text-ink-300/60">A good overhead view makes card identify far more reliable.</p>
        <ul className="space-y-3">
          {TIPS.map(([title, body]) => (
            <li key={title} className="flex gap-3">
              <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-ink-500" />
              <div>
                <p className="font-medium text-white">{title}</p>
                <p className="text-sm text-ink-300/60">{body}</p>
              </div>
            </li>
          ))}
        </ul>
        <button
          onClick={onClose}
          className="mt-5 w-full rounded-lg bg-ink-500 py-2.5 font-medium text-white hover:bg-ink-500/80"
        >
          Got it
        </button>
      </div>
    </div>
  );
}
