// React hook tying a click to the identify pipeline, plus history and manual/alternate selection.
// Lazily loads the catalog (1.5MB) and warms OpenCV/Tesseract on first use so the landing page
// stays light.
import { useCallback, useRef, useState } from 'react';
import type { IdentifyResult } from '@inklink/shared';
import { cards, sets, imageUrl } from '@inklink/card-data';
import { buildCatalogIndex, type CatalogIndex } from './catalogIndex.js';
import { identifyAt, identifyRegion as identifyRegionFn } from './pipeline.js';
import { warmCv } from './opencv.js';
import { warmOcr } from './ocr.js';

export type IdentifyStatus = 'idle' | 'loading' | 'working' | 'done' | 'failed';

const HISTORY_MAX = 12;

function resultForCard(
  index: CatalogIndex,
  cardId: string,
  source: IdentifyResult['source'],
  confidence = 1,
): IdentifyResult | null {
  const card = index.byId.get(cardId);
  if (!card) return null;
  return {
    cardId: card.id,
    name: card.name,
    confidence,
    imageUrl: imageUrl(card.id) ?? card.remoteImageUrl ?? '',
    alternates: [],
    source,
  };
}

export interface UseIdentify {
  status: IdentifyStatus;
  result: IdentifyResult | null;
  error: string | null;
  history: IdentifyResult[];
  pinned: IdentifyResult[];
  isOpen: boolean;
  index: CatalogIndex | null;
  /** Start loading recognition dependencies in response to user intent (hover/press). */
  prepare: () => void;
  identify: (video: HTMLVideoElement, clientX: number, clientY: number) => Promise<void>;
  identifyRegion: (
    video: HTMLVideoElement,
    c0x: number,
    c0y: number,
    c1x: number,
    c1y: number,
  ) => Promise<void>;
  selectAlternate: (cardId: string) => void;
  manualSelect: (cardId: string) => void;
  togglePin: (cardId: string) => void;
  clear: () => void;
}

export function useIdentify(): UseIdentify {
  const [status, setStatus] = useState<IdentifyStatus>('idle');
  const [result, setResult] = useState<IdentifyResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<IdentifyResult[]>([]);
  const [pinned, setPinned] = useState<IdentifyResult[]>([]);
  const [isOpen, setOpen] = useState(false);
  const [index, setIndex] = useState<CatalogIndex | null>(null);
  const indexRef = useRef<CatalogIndex | null>(null);
  const busyRef = useRef(false);

  // Recognition is a large optional payload. Warm it when the user points at a video tile instead
  // of on every room visit; ensureIndex repeats this safely for touch-first devices.
  const prepare = useCallback(() => {
    warmCv();
    warmOcr();
  }, []);

  const ensureIndex = useCallback(async (): Promise<CatalogIndex> => {
    if (indexRef.current) return indexRef.current;
    setStatus('loading');
    prepare();
    const built = buildCatalogIndex(cards, sets);
    indexRef.current = built;
    setIndex(built);
    return built;
  }, [prepare]);

  const pushHistory = useCallback((r: IdentifyResult) => {
    setHistory((prev) => [r, ...prev.filter((h) => h.cardId !== r.cardId)].slice(0, HISTORY_MAX));
  }, []);

  const run = useCallback(
    async (work: (idx: CatalogIndex) => Promise<IdentifyResult | null>) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setOpen(true);
      setError(null);
      try {
        const idx = await ensureIndex();
        setStatus('working');
        const r = await work(idx);
        if (r) {
          setResult(r);
          setStatus('done');
          pushHistory(r);
        } else {
          setResult(null);
          setStatus('failed');
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : 'identify failed');
        setStatus('failed');
      } finally {
        busyRef.current = false;
      }
    },
    [ensureIndex, pushHistory],
  );

  const identify = useCallback(
    (video: HTMLVideoElement, clientX: number, clientY: number) =>
      run((idx) => identifyAt(video, clientX, clientY, idx)),
    [run],
  );

  const identifyRegion = useCallback(
    (video: HTMLVideoElement, c0x: number, c0y: number, c1x: number, c1y: number) =>
      run((idx) => identifyRegionFn(video, c0x, c0y, c1x, c1y, idx)),
    [run],
  );

  const pick = useCallback(
    (cardId: string, source: IdentifyResult['source']) => {
      const idx = indexRef.current;
      if (!idx) return;
      const r = resultForCard(idx, cardId, source);
      if (r) {
        setResult(r);
        setStatus('done');
        setOpen(true);
        pushHistory(r);
      }
    },
    [pushHistory],
  );

  const selectAlternate = useCallback((cardId: string) => pick(cardId, 'phash'), [pick]);
  const manualSelect = useCallback((cardId: string) => pick(cardId, 'manual'), [pick]);
  const togglePin = useCallback((cardId: string) => {
    setPinned((prev) => {
      if (prev.some((p) => p.cardId === cardId)) return prev.filter((p) => p.cardId !== cardId);
      const card = indexRef.current?.byId.get(cardId);
      const fromHistory = history.find((h) => h.cardId === cardId);
      const entry: IdentifyResult | undefined =
        fromHistory ??
        (card
          ? { cardId, name: card.name, confidence: 1, imageUrl: imageUrl(card.id) ?? card.remoteImageUrl ?? '', alternates: [], source: 'manual' }
          : undefined);
      return entry ? [entry, ...prev].slice(0, 8) : prev;
    });
  }, [history]);
  const clear = useCallback(() => {
    setOpen(false);
    setResult(null);
    setStatus('idle');
    setError(null);
  }, []);

  return {
    status,
    result,
    error,
    history,
    pinned,
    isOpen,
    index,
    prepare,
    identify,
    identifyRegion,
    selectAlternate,
    manualSelect,
    togglePin,
    clear,
  };
}
