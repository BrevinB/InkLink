// Tesseract.js OCR over the flattened card. We OCR the whole card and let the text heuristics
// (extractCardNames / parseCardNumber) filter title + collector line from the rules-text noise —
// mirroring the legacy "OCR everything, then filter" approach. The worker is created once, lazily.
import { createWorker, type Worker } from 'tesseract.js';

let workerPromise: Promise<Worker> | null = null;

async function getWorker(): Promise<Worker> {
  if (!workerPromise) {
    console.log('[ocr] initializing Tesseract worker…');
    workerPromise = createWorker('eng').then((w) => { console.log('[ocr] worker ready'); return w; });
  }
  return workerPromise;
}

export async function ocrLines(canvas: HTMLCanvasElement): Promise<string[]> {
  const worker = await getWorker();
  console.log('[ocr] recognize start');
  const { data } = await worker.recognize(canvas);
  console.log('[ocr] recognize done');
  const fromLines = data.lines?.map((l) => l.text.trim()).filter(Boolean);
  if (fromLines && fromLines.length) return fromLines;
  return data.text
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Warm the OCR worker ahead of first use (call when the identify feature is first opened). */
export function warmOcr(): void {
  void getWorker();
}
