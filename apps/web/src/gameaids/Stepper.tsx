interface Props {
  label: string;
  value: number;
  onAdjust: (delta: number) => void;
  highlight?: boolean;
  accent?: string; // tailwind text color class for the value
}

/** A compact −/value/+ counter. Used for lore and ink. */
export function Stepper({ label, value, onAdjust, highlight, accent = 'text-white' }: Props) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-10 shrink-0 text-xs uppercase tracking-wide text-ink-300/50">{label}</span>
      <button
        onClick={() => onAdjust(-1)}
        aria-label={`decrease ${label}`}
        className="grid h-7 w-7 place-items-center rounded-md bg-ink-800 text-lg leading-none text-ink-300 ring-1 ring-ink-700 hover:bg-ink-700"
      >
        −
      </button>
      <span
        className={`min-w-[2ch] text-center text-xl font-bold tabular-nums ${
          highlight ? 'text-lore drop-shadow-[0_0_6px_rgba(245,197,66,0.7)]' : accent
        }`}
      >
        {value}
      </span>
      <button
        onClick={() => onAdjust(1)}
        aria-label={`increase ${label}`}
        className="grid h-7 w-7 place-items-center rounded-md bg-ink-800 text-lg leading-none text-ink-300 ring-1 ring-ink-700 hover:bg-ink-700"
      >
        +
      </button>
    </div>
  );
}
