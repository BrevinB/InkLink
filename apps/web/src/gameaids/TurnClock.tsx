import { useEffect, useState } from 'react';

/** Elapsed time on the current turn. Resets locally whenever the turn number changes (each client
 *  starts its clock when it sees the turn advance — approximately synced, good enough for play). */
export function TurnClock({ turnNumber }: { turnNumber: number }) {
  const [start, setStart] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setStart(Date.now());
    setNow(Date.now());
  }, [turnNumber]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const secs = Math.max(0, Math.floor((now - start) / 1000));
  const mm = String(Math.floor(secs / 60)).padStart(2, '0');
  const ss = String(secs % 60).padStart(2, '0');
  return <span className="tabular-nums text-ink-300/70">{mm}:{ss}</span>;
}
