import { useEffect, useRef, useState } from 'react';
import { ConnectionQuality } from 'livekit-client';
import type { ParticipantInfo } from '../lib/useLiveKitRoom.js';

const QUALITY_COLOR: Record<string, string> = {
  [ConnectionQuality.Excellent]: 'bg-emerald-400',
  [ConnectionQuality.Good]: 'bg-emerald-400',
  [ConnectionQuality.Poor]: 'bg-amber-400',
  [ConnectionQuality.Lost]: 'bg-red-500',
  [ConnectionQuality.Unknown]: 'bg-ink-700',
};

interface Props {
  info: ParticipantInfo;
  displayName: string;
  isActiveTurn: boolean;
  lore: number | undefined;
  /** Focus-layout thumbnail click (select as the big feed). */
  onClick?: () => void;
  /** Click-to-identify: fires with the tile's <video> and the click point. */
  onIdentify?: (video: HTMLVideoElement, clientX: number, clientY: number) => void;
  /** Drag-to-select identify: fires with the dragged box (client coords) for hard-to-detect cards. */
  onIdentifyRegion?: (
    video: HTMLVideoElement,
    c0x: number,
    c0y: number,
    c1x: number,
    c1y: number,
  ) => void;
  /** Begin loading the optional recognition stack when the user shows intent to scan. */
  onPrepareIdentify?: () => void;
  /** True while an identify is in flight — shows a marker at the click so you keep watching the game. */
  busy?: boolean;
}

const DRAG_THRESHOLD = 14; // px of movement before a press becomes a box-drag rather than a click

/**
 * One participant's overhead feed: video + name label + turn dot. The <video> element is exposed
 * via ref for Phase 2 (click-to-identify grabs frames from it). `muted` on local avoids hearing
 * your own audio; remote audio is rendered separately by the LiveKit hook.
 */
export function ParticipantTile({
  info,
  displayName,
  isActiveTurn,
  lore,
  onClick,
  onIdentify,
  onIdentifyRegion,
  onPrepareIdentify,
  busy,
}: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const dragStart = useRef<{ x: number; y: number } | null>(null);
  const [marker, setMarker] = useState<{ l: number; t: number } | null>(null);
  const [dragRect, setDragRect] = useState<{ l: number; t: number; w: number; h: number } | null>(null);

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
  const canIdentify = !!onIdentify && hasVideo;
  const canDrag = !!onIdentifyRegion && hasVideo;

  function onPointerDown(e: React.PointerEvent) {
    // Track the press whenever any interaction is possible — focus-layout thumbnails pass only
    // onClick, and onPointerUp needs a start point to reach its click fallback.
    if (!canIdentify && !canDrag && !onClick) return;
    dragStart.current = { x: e.clientX, y: e.clientY };
    if (canIdentify || canDrag) onPrepareIdentify?.();
    // Ask for full-res delivery now so the high layer is arriving by the time frames are sampled.
    if (canIdentify || canDrag) info.boostQuality?.();
  }

  function onPointerMove(e: React.PointerEvent) {
    const start = dragStart.current;
    if (!start || !canDrag) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    const box = containerRef.current?.getBoundingClientRect();
    if (!box) return;
    setDragRect({
      l: Math.min(start.x, e.clientX) - box.left,
      t: Math.min(start.y, e.clientY) - box.top,
      w: Math.abs(dx),
      h: Math.abs(dy),
    });
  }

  function dropMarker(cx: number, cy: number) {
    const box = containerRef.current?.getBoundingClientRect();
    if (box) setMarker({ l: cx - box.left, t: cy - box.top });
  }

  function onPointerUp(e: React.PointerEvent) {
    const start = dragStart.current;
    dragStart.current = null;
    setDragRect(null);
    if (!start) return;
    const moved = Math.hypot(e.clientX - start.x, e.clientY - start.y);
    const video = videoRef.current;
    if (!video) {
      if (!canIdentify) onClick?.();
      return;
    }
    if (moved >= DRAG_THRESHOLD && canDrag) {
      dropMarker((start.x + e.clientX) / 2, (start.y + e.clientY) / 2);
      onIdentifyRegion!(video, start.x, start.y, e.clientX, e.clientY);
    } else if (canIdentify) {
      dropMarker(e.clientX, e.clientY);
      onIdentify!(video, e.clientX, e.clientY);
    } else {
      onClick?.();
    }
  }

  // The marker lives only while an identify is in flight (this tile set it on click).
  useEffect(() => {
    if (!busy) setMarker(null);
  }, [busy]);

  return (
    <div
      ref={containerRef}
      onPointerEnter={canIdentify || canDrag ? onPrepareIdentify : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerLeave={() => { dragStart.current = null; setDragRect(null); }}
      className={`group relative h-full w-full select-none overflow-hidden rounded-xl bg-ink-900 ring-1 ${
        isActiveTurn ? 'ring-2 ring-lore' : 'ring-ink-700/60'
      } ${onClick || canIdentify ? 'cursor-pointer' : ''} ${canIdentify ? 'hover:ring-ink-500' : ''}`}
      data-identity={info.identity}
    >
      {canIdentify && (
        <div className="pointer-events-none absolute right-2 top-2 z-10 rounded-md bg-ink-950/70 px-2 py-1 text-[11px] text-ink-300/80 opacity-0 transition group-hover:opacity-100">
          click a card — or drag a box if it misses
        </div>
      )}
      {dragRect && (
        <div
          className="pointer-events-none absolute z-20 rounded-sm border-2 border-lore bg-lore/10"
          style={{ left: dragRect.l, top: dragRect.t, width: dragRect.w, height: dragRect.h }}
        />
      )}
      {marker && busy && (
        <div
          className="pointer-events-none absolute z-20 -translate-x-1/2 -translate-y-1/2"
          style={{ left: marker.l, top: marker.t }}
        >
          <span className="block h-7 w-7 animate-ping rounded-full bg-lore/40" />
          <span className="absolute inset-0 m-auto h-3 w-3 rounded-full bg-lore shadow-[0_0_10px] shadow-lore" />
        </div>
      )}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={info.isLocal}
        className={`h-full w-full object-cover ${hasVideo ? '' : 'opacity-0'}`}
      />
      {!hasVideo && (
        <div className="absolute inset-0 grid place-items-center text-ink-300/40">
          <span className="text-sm">{info.videoTrack ? 'camera off' : 'no camera feed'}</span>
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
        <span
          className={`h-2 w-2 shrink-0 rounded-full ${QUALITY_COLOR[info.quality] ?? 'bg-ink-700'}`}
          title={`connection: ${info.quality}`}
        />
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
