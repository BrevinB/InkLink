import { useEffect, useRef } from 'react';
import type { ParticipantInfo } from '../lib/useLiveKitRoom.js';

interface Props {
  info: ParticipantInfo;
  displayName: string;
  isActiveTurn: boolean;
  lore: number | undefined;
  onClick?: () => void;
}

/**
 * One participant's overhead feed: video + name label + turn dot. The <video> element is exposed
 * via ref for Phase 2 (click-to-identify grabs frames from it). `muted` on local avoids hearing
 * your own audio; remote audio is rendered separately by the LiveKit hook.
 */
export function ParticipantTile({ info, displayName, isActiveTurn, lore, onClick }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const el = videoRef.current;
    const track = info.videoTrack;
    if (!el || !track) return;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [info.videoTrack]);

  const hasVideo = !!info.videoTrack && !info.videoMuted;

  return (
    <div
      onClick={onClick}
      className={`group relative h-full w-full overflow-hidden rounded-xl bg-ink-900 ring-1 ${
        isActiveTurn ? 'ring-2 ring-lore' : 'ring-ink-700/60'
      } ${onClick ? 'cursor-pointer' : ''}`}
      data-identity={info.identity}
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={info.isLocal}
        className={`h-full w-full object-cover ${hasVideo ? '' : 'opacity-0'}`}
      />
      {!hasVideo && (
        <div className="absolute inset-0 grid place-items-center text-ink-300/40">
          <span className="text-sm">{info.videoTrack ? 'camera off' : 'connecting…'}</span>
        </div>
      )}

      <div className="absolute inset-x-0 bottom-0 flex items-center gap-2 bg-gradient-to-t from-ink-950/90 to-transparent px-3 py-2">
        <span
          className={`h-2.5 w-2.5 shrink-0 rounded-full ${
            isActiveTurn ? 'bg-lore shadow-[0_0_8px] shadow-lore' : 'bg-ink-700'
          }`}
          title={isActiveTurn ? 'Active turn' : undefined}
        />
        <span className="truncate text-sm font-medium text-white">
          {displayName}
          {info.isLocal && <span className="ml-1 text-ink-300/60">(you)</span>}
        </span>
        {lore !== undefined && (
          <span className="ml-auto flex items-center gap-1 text-sm font-semibold text-lore">
            {lore}
            <span className="text-ink-300/50">lore</span>
          </span>
        )}
      </div>
    </div>
  );
}
