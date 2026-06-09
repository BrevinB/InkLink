// Canonical card-data types. The generated JSON in ./generated is produced by
// scripts/build-catalog.mjs from the legacy Ink Well Keeper per-set files.
// See docs/DATA-NOTES.md for field provenance and quirks.

export type CardVariant = 'Normal' | 'Enchanted' | 'Epic' | 'Iconic' | 'Promo';

export interface Card {
  /** Stable primary key, e.g. "The_First_Chapter_1_Ariel___On_Human_Legs". */
  id: string;
  /** e.g. "TFC-001". Null for some promo / -000 rows. */
  uniqueId: string | null;
  /** Full display name, e.g. "Ariel - On Human Legs". */
  name: string;
  /** Set slug, e.g. "the_first_chapter". Matches the legacy data file / image dir. */
  setId: string;
  /** Canonical joinable set code (uniqueId prefix), e.g. "TFC", "TUR", "ARI". */
  setCode: string;
  setName: string;
  /** Printed collector number. Null when the source row had no number (e.g. -000 rows). */
  cardNumber: number | null;
  variant: CardVariant | string;
  rarity: string | null;
  /** Character | Action | Item | Location | Song | ... */
  type: string | null;
  cost: number | null;
  /** Single ink, or a dual-ink string. */
  inkColor: string | null;
  inkwell: boolean | null;
  strength: number | null;
  willpower: number | null;
  lore: number | null;
  cardText: string;
  franchise: string | null;
  /** Remote high-res image (Lorcast CDN AVIF). Primary image source for the app. */
  remoteImageUrl: string | null;
}

export interface CardSet {
  id: string;
  name: string;
  code: string;
  /** Numbered main sets have a setNumber; promos/specials are null. */
  setNumber: number | null;
  /** True chronological release order (1 = oldest). */
  releaseOrder: number;
  promo: boolean;
  hasLocalImages: boolean;
  /** Number of records in our catalog for this set (includes variants). */
  cardCount: number;
  /** Printed base-set total on the collector line (e.g. "/204"); null for some sets. */
  printedTotal: number | null;
}

export interface CardImageEntry {
  /** Remote Lorcast CDN URL (primary). */
  remote: string | null;
  variant: string;
  hasLocal: boolean;
  /** Set slug dir under Resources/CardImages, present iff hasLocal. */
  localDir?: string;
  /** Resolved on-disk filename, present iff hasLocal. */
  localFile?: string;
  localExt?: string;
}
