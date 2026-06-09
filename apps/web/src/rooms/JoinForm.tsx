import { useEffect, useState } from 'react';
import { type CameraDevice, listCameras, requestCameraPermission } from '../lib/cameras.js';

interface Props {
  roomId: string;
  defaultName: string;
  onJoin: (name: string, deviceId: string | undefined) => Promise<void>;
}

export function JoinForm({ roomId, defaultName, onJoin }: Props) {
  const [name, setName] = useState(defaultName);
  const [cameras, setCameras] = useState<CameraDevice[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [perm, setPerm] = useState<'asking' | 'granted' | 'denied'>('asking');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      const ok = await requestCameraPermission();
      if (!active) return;
      setPerm(ok ? 'granted' : 'denied');
      if (ok) {
        const cams = await listCameras();
        if (!active) return;
        setCameras(cams);
        setDeviceId((d) => d || cams[0]?.deviceId || '');
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onJoin(name.trim() || 'Player', deviceId || undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to join');
      setBusy(false);
    }
  }

  return (
    <div className="grid h-full place-items-center p-6">
      <form
        onSubmit={submit}
        className="w-full max-w-sm space-y-5 rounded-2xl bg-ink-900 p-6 ring-1 ring-ink-700/60"
      >
        <div>
          <h1 className="text-xl font-semibold text-white">Join the table</h1>
          <p className="mt-1 text-sm text-ink-300/60">
            Room <span className="font-mono text-ink-300">{roomId}</span>
          </p>
        </div>

        <label className="block">
          <span className="text-sm text-ink-300/70">Your name</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Player"
            maxLength={24}
            autoFocus
            className="mt-1 w-full rounded-lg bg-ink-800 px-3 py-2 text-white outline-none ring-1 ring-ink-700 focus:ring-ink-500"
          />
        </label>

        <label className="block">
          <span className="text-sm text-ink-300/70">Overhead camera</span>
          <select
            value={deviceId}
            onChange={(e) => setDeviceId(e.target.value)}
            disabled={perm !== 'granted'}
            className="mt-1 w-full rounded-lg bg-ink-800 px-3 py-2 text-white outline-none ring-1 ring-ink-700 focus:ring-ink-500 disabled:opacity-50"
          >
            {cameras.length === 0 && <option>No cameras found</option>}
            {cameras.map((c) => (
              <option key={c.deviceId} value={c.deviceId}>
                {c.label}
              </option>
            ))}
          </select>
          <span className="mt-1 block text-xs text-ink-300/50">
            Point it down at your playmat. A phone works great as the overhead cam.
          </span>
        </label>

        {perm === 'denied' && (
          <p className="text-sm text-red-400">
            Camera access denied. Enable it in your browser to publish your feed.
          </p>
        )}
        {error && <p className="text-sm text-red-400">{error}</p>}

        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-lg bg-ink-500 py-2.5 font-medium text-white transition hover:bg-ink-500/80 disabled:opacity-50"
        >
          {busy ? 'Joining…' : 'Join table'}
        </button>
      </form>
    </div>
  );
}
