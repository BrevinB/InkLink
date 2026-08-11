import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Disclaimer } from '../components/Disclaimer.js';
import { createRoom, getRoomInfo } from '../lib/api.js';

export function Landing() {
  const navigate = useNavigate();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const roomId = await createRoom();
      navigate(`/room/${roomId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create room');
      setBusy(false);
    }
  }

  async function join(e: React.FormEvent) {
    e.preventDefault();
    const id = code.trim().toLowerCase();
    if (!id) return;
    setBusy(true);
    setError(null);
    try {
      // A typo'd code would silently auto-create a fresh empty room — check it exists first.
      const info = await getRoomInfo(id);
      if (!info.exists) {
        setError(`Room "${id}" wasn't found — double-check the code.`);
        setBusy(false);
        return;
      }
      navigate(`/room/${id}`);
    } catch {
      setError("Can't reach the server — try again in a moment.");
      setBusy(false);
    }
  }

  return (
    <div className="flex h-full flex-col">
      <div className="grid min-h-0 flex-1 place-items-center p-6">
        <div className="w-full max-w-md space-y-8 text-center">
          <div className="space-y-3">
            <h1 className="text-4xl font-bold text-white">InkLink</h1>
            <p className="text-ink-300/70">
              Play <strong>physical</strong> Disney Lorcana with friends over video. Click any card
              in any feed to see it in high-res.
            </p>
            <p className="text-xs text-ink-300/40">
              Point an overhead cam at your playmat · invite friends by link
            </p>
          </div>

          <button
            onClick={create}
            disabled={busy}
            className="w-full rounded-xl bg-ink-500 py-3 text-lg font-medium text-white transition hover:bg-ink-500/80 disabled:opacity-50"
          >
            {busy ? 'Creating…' : 'Create a room'}
          </button>

          <form onSubmit={join} className="flex gap-2">
            <input
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="Enter a room code"
              className="flex-1 rounded-lg bg-ink-800 px-3 py-2 text-center font-mono text-white outline-none ring-1 ring-ink-700 focus:ring-ink-500"
            />
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-ink-800 px-4 py-2 text-white ring-1 ring-ink-700 hover:bg-ink-700 disabled:opacity-50"
            >
              Join
            </button>
          </form>

          {error && <p className="text-sm text-red-400">{error}</p>}
        </div>
      </div>
      <Disclaimer />
    </div>
  );
}
