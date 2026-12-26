# Legacy Data Notes — Ink Well Keeper → InkLink

> Ground-truth audit of the legacy *Ink Well Keeper* iOS assets that InkLink reuses.
> Derived from a parallel audit of `Data/`, `Resources/CardImages/`, `sets.json`, and the
> Swift scanner. **Read this before touching the data-ingest pipeline** — the plan's
> assumptions (single `metadata.json`, clean image keys, feature-print recognition) are
> all wrong; the reality is documented here.

Legacy source root (NOT in this repo):
`/Users/brevin/Developer/Inkwell Keeper/Inkwell Keeper/`

## Card catalog: 28 per-set JSON files (not one metadata.json)

Cards live in `Data/<slug>.json`, each shaped `{ setName, setCode, cardCount, cards: [...] }`.
Each card: `id, uniqueId, name, cost, type, rarity, setName, setCode, cardNumber, variant,
inkColor, inkwell, strength, willpower, lore, cardText, imageUrl, franchise`.

- `id` — stable join key, e.g. `The_First_Chapter_1_Ariel___On_Human_Legs`. **Use as the catalog primary key.**
- `uniqueId` — e.g. `TFC-001`. Can be empty/null in some promo/`-000` rows.
- `imageUrl` — remote Lorcast CDN AVIF (`https://cards.lorcast.io/card/digital/large/...avif`).
- `cardNumber` — int; can be `null` (e.g. ROJ/FAB `-000` rows) → handle before formatting.

### Files to INCLUDE in the merge (28 sets)
All `Data/<slug>.json` listed in the set table below.

### Files to EXCLUDE
`Data/.json` (stale malformed master; 2352 rows / 985 ids, broken id scheme — DO NOT use),
`sets.json` (set metadata only — use for the set table, not cards), `starter_decks.json`,
`migration_map.json`, `SetsDataManager.swift`, `*.backup*`, `backups/`, any `.DS_Store`.

### Enum values observed
- `variant`: `Normal`, `Enchanted`, `Epic`, `Iconic`, `Promo`
- `rarity`: Common, Uncommon, Rare, Super Rare, Legendary, Enchanted (+ promo)
- `type`: Character, Action, Item, Location, Song (Action subtype)
- `inkColor`: Amber, Amethyst, Emerald, Ruby, Sapphire, Steel (+ dual-ink combos)

### Known inconsistencies
- `cardCount` header / `sets.json.cardCount` = **official base size** (e.g. 204), which is
  SMALLER than the actual record count (includes enchanted/epic/iconic/promo). Use record count.
- Some files have a placeholder `setCode: "UNK"` (epcot, promo_set_3, winterspell). Derive the
  real code from the `uniqueId` prefix (see set table).
- Empty `uniqueId` rows exist: promo_set_1 (2), into_the_inklands (5), promo_set_2 (1),
  fabled (1), reign_of_jafar (5).

## Canonical set table (28 sets)

`setCode` below is the **canonical/joinable** code (uniqueId prefix), which differs from
`sets.json.setCode` for several sets. `releaseOrder` is true chronological (differs from the
app's `setNumber` sort — Fabled released before Archazia's/Jafar).

| # | Set | setCode | slug | records | local imgs | notes |
|---|-----|---------|------|---------|-----------|-------|
| 1 | The First Chapter | TFC | the_first_chapter | 216 | yes | legacy img prefix `1-` + `TFC-` |
| 2 | Promo Set 1 | P1 | promo_set_1 | 41 | yes | non-numeric nums (P1-25ja, P1-25zh) |
| 3 | Rise of the Floodborn | ROF | rise_of_the_floodborn | 216 | yes | legacy img prefix `2-` + `ROF-` |
| 4 | Into the Inklands | ITI | into_the_inklands | 226 | yes | img codes `3-`/`INK-`/`ITI-` |
| 5 | Ursula's Return | **TUR** | ursulas_return | 225 | yes | sets.json says URS (wrong); cards=TUR; img `URS-`/`URs-`/`TUR-` |
| 6 | Challenge Promo | CP | challenge_promo | 9 | yes | numbering starts CP-006; mixed `CP-`/`cp-` |
| 7 | Shimmering Skies | SSK | shimmering_skies | 223 | yes | |
| 8 | Promo Set 2 | P2 | promo_set_2 | 38 | yes | some variant tokens (P2-24B) |
| 9 | D23 Collection | D23 | d23_collection | 9 | yes | |
| 10 | Azurite Sea | AZS | azurite_sea | 222 | yes | |
| 11 | EPCOT Festival of the Arts | **EFA** | epcot_festival_of_the_arts | 3 | **no** | header UNK; cards use `DIS-` prefix |
| 12 | Fabled | FAB | fabled | 243 | yes | variants enchanted/epic/iconic; starts FAB-000 |
| 13 | Archazia's Island | **ARI** | archazias_island | 222 | yes | sets.json says ARC (wrong); cards=ARI; img `ARC-`/`ARI-` |
| 14 | Promo Set 3 | P3 | promo_set_3 | 48 | **no** | header UNK; uniqueId=P3 |
| 15 | Reign of Jafar | ROJ | reign_of_jafar | 227 | yes | starts ROJ-000; **missing enchanted block 223-240** |
| 16 | Whispers in the Well | WIW | whispers_in_the_well | 242 | yes | avif-only; enchanted/epic/iconic 223-242 |
| 17 | Lorcana Challenge Year 3 | C2 | lorcana_challenge_year_3 | 14 | **no** | |
| 18 | Winterspell | **WIN** | winterspell | 242 | **no** | header UNK; cards use numeric `11-` prefix |
| 19 | Wilds Unknown | WU | wilds_unknown | 243 | yes | |
| 20 | Illumineer's Quest: Deep Trouble | Q1 | illumineers_quest_deep_trouble | 31 | yes | |
| 21 | Illumineer's Quest: Palace Heist | Q2 | illumineers_quest_palace_heist | 35 | yes | |
| 22 | Attack of the Vine! | AOV | attack_of_the_vine | 247 | yes | set 13 |
| 23 | Curator's Collection: Heroines | CC1 | curators_collection_heroines_edition | 6 | yes | |
| 24 | Promo Set 4 | P4 | promo_set_4 | 10 | yes | |
| 25 | Promo Set PD1 | PD1 | promo_set_pd1 | 15 | yes | |
| 26 | Illumineer's Quest: Great Hunny Rescue | Q3 | illumineers_quest_the_great_hunny_rescue | 37 | yes | |
| 27 | Hyperia City | HYC | hyperia_city | 242 | yes | set 14 |
| 28 | Promo Set RPH | RPH | promo_set_rph | 7 | yes | |

**Updated 2026-12-26:** every set now has local art; only 14 oddly numbered variants (e.g. ITI 4a-4e)
are remote-only. The per-set counts and image notes for rows 1-18 above are from the original audit.

The committed pHash and ORB recognition indexes cover these too: their public Lorcast
images are downloaded into a temporary build cache when the index scripts run with
`INCLUDE_REMOTE_IMAGES=1`. No remote image is needed while matching in the browser.

## Images: `Resources/CardImages/<slug>/`

~5,546 files total. **AVIF is primary** (3,077); JPG duplicates exist for most older sets
(2,469). avif-only sets: whispers_in_the_well, promo_set_2, challenge_promo, d23_collection.

### Naming convention
`<leadingToken>-<NNN>[-<variantLowercase>].<ext>`
- `<leadingToken>` = the **alpha setCode** (TFC, ROF, AZS, FAB…) for all sets EXCEPT the first
  three, which ALSO have a legacy `<setNumber>-…-normal` scheme (`1-`, `2-`, `3-`). Promos never
  use a numeric prefix.
- `<NNN>` = card number zero-padded to 3 (card 1 → `001`; ROJ/FAB start at `000`).
- Base/Normal variant has **no suffix**; non-base appends lowercase: `-enchanted`, `-epic`,
  `-iconic`, `-promo`. (Legacy scheme appends `-normal` to base.)

### Mapping rule (card JSON entry → local image path)
```
dir       = Resources/CardImages/<slug>/        # dir = SLUG, not setCode
filename  = <setCode>-<pad3(cardNumber)><variant==Normal ? "" : "-"+lower(variant)>.avif
```
**Gotchas that break naive lookup** — resolver must try fallbacks in order:
1. avif first, then jpg.
2. Alternate on-disk codes: ITI↔INK↔`3`, TUR↔URS↔`URs`, ARI↔ARC, CP↔cp.
3. Legacy numeric prefix (`1-/2-/3-`) + `-normal` suffix for first 3 sets.
4. ROJ/FAB number from `000`.
5. Promo non-numeric number tokens (P1-25ja, P2-24B) — match by uniqueId suffix, not `%03d`.
6. `cardNumber` can be null → no local image.

Card numbers are contiguous `001..max` per released set once alternate codes are merged.
Enchanted/Epic/Iconic high-number cards DO have local images (except ROJ 223-240).

## Recognition (the real IP) — see `RECOGNITION.md`
The native scanner is **OCR-first**, NOT feature-print/pHash (the plan was wrong). The
reusable logic is pure string/array heuristics: collector-number parsing, fuzzy name matching,
set/variant resolution. Full port spec lives in `RECOGNITION.md`.
