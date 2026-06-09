// Pure text heuristics ported from the legacy Ink Well Keeper scanner (CameraManager.swift).
// These turn raw OCR lines into (a) candidate card-name queries and (b) a parsed collector number.
// No catalog dependency -> trivially unit-testable. See RECOGNITION.md.

export function normalizeSearchText(s: string): string {
  return s
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isTitleCase(s: string): boolean {
  // every whitespace-separated word starts uppercase and the rest matches a title-cased render
  return s
    .split(/\s+/)
    .every((w) => w.length === 0 || (w[0] === w[0]!.toUpperCase() && w[0] !== w[0]!.toLowerCase()));
}

const EXCLUDE_KEYWORDS = ['characters get', 'at the start', 'while here', '/204', '© while here'];
const RULES_TEXT_PATTERNS = ['get +', '+1 ©', ' turn'];

/**
 * Classify OCR lines into prioritized card-name queries:
 *   1. every "MAIN - Sub" combination
 *   2. main names (ALL CAPS)
 *   3. sub names (Title Case)
 *   4. other single-word names
 */
export function extractCardNames(lines: string[]): string[] {
  const mains: string[] = [];
  const subs: string[] = [];
  const others: string[] = [];

  for (const raw of lines) {
    const text = raw.trim();
    const lower = text.toLowerCase();
    if (text.length < 2) continue;
    if ([...text].every((c) => /[0-9]/.test(c) || /[^\p{L}\p{N}]/u.test(c))) continue; // all num/punct
    if (EXCLUDE_KEYWORDS.includes(lower)) continue;
    if (RULES_TEXT_PATTERNS.some((p) => lower.includes(p))) continue;

    const hasSpace = /\s/.test(text);
    if (text.length >= 3 && text === text.toUpperCase()) {
      mains.push(text);
    } else if (hasSpace && isTitleCase(text) && text.length > 5 && !/(ground|haven)/i.test(text)) {
      subs.push(text);
    } else if (text.length > 3 && /\p{Lu}/u.test(text[0] ?? '') && !hasSpace) {
      others.push(text);
    }
  }

  const queries: string[] = [];
  for (const m of mains) for (const s of subs) queries.push(`${m} - ${s}`);
  queries.push(...mains, ...subs, ...others);
  return [...new Set(queries)];
}

export interface ParsedNumber {
  cardNumber: number;
  setTotal: number;
  /** Printed set identifier (numeric like "9" or alphanumeric like "P1"); may be absent. */
  setToken?: string;
}

const FULL_RE = /(\d{1,4})\s*\/\s*(\d{2,4})\s*[·.\-\s]+\s*EN\s*[·.\-\s]+\s*([A-Z0-9]+)/i;
const SIMPLE_RE = /(\d{1,4})\s*\/\s*(\d{2,4})/;

/** Parse a collector line such as "47/204 · EN · 1" or "207/204". */
export function parseCardNumber(lines: string[]): ParsedNumber | null {
  const joined = lines.join(' ');
  const full = FULL_RE.exec(joined);
  if (full) {
    const cardNumber = Number(full[1]);
    const setTotal = Number(full[2]);
    if (cardNumber > 0 && setTotal > 0) return { cardNumber, setTotal, setToken: full[3] };
  }
  const simple = SIMPLE_RE.exec(joined);
  if (simple) {
    const cardNumber = Number(simple[1]);
    const setTotal = Number(simple[2]);
    if (cardNumber > 0 && setTotal > 0) return { cardNumber, setTotal };
  }
  return null;
}
