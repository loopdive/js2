// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #2720 — non-Unicode (legacy) case folding for the standalone regex engine.
 *
 * The pure-WasmGC matcher works on UTF-16 code units. Under the `i` flag WITHOUT
 * `u`/`v`, §22.2.2.9.3 Canonicalize folds each code unit through the Unicode
 * default UPPERCASE mapping — not ASCII-only — so `/Ä/i` matches `ä`, `/Σ/i`
 * matches `σ`/`ς`, Cyrillic case pairs match, etc. (`u`/`v` mode uses simple
 * case folding and is already handled at parse time by the host-oracle in
 * `unicode.ts`; this module is the NON-unicode arm only.)
 *
 * The fold is desugared AT COMPILE TIME into plain unit CLASS ranges, so the
 * emitted matcher holds no table. A pattern that is made at run time is folded
 * by the same table there (#9492, `case-images.ts` of the run-time compiler).
 */
import { CASE_PAIR_RUNS } from "../shared/contracts/standalone-case-tables.js";

type Ranges = Array<[number, number]>;

/** Coalesce single-unit and range entries into sorted, merged inclusive ranges. */
function coalesce(ranges: Ranges): Ranges {
  const sorted = ranges.filter(([a, b]) => a <= b).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const out: Ranges = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last !== undefined && a <= last[1] + 1) {
      if (b > last[1]) last[1] = b;
    } else {
      out.push([a, b]);
    }
  }
  return out;
}

/** The characters equal to those of [lo, hi] that `distance` leads to, from a run that starts at `start`. */
function* images([lo, hi]: [number, number], start: number, end: number, stride: number, distance: number) {
  for (let unit = start; unit <= end; unit += stride)
    if (unit >= lo && unit <= hi) yield [unit + distance, unit + distance] as [number, number];
}

/**
 * Expand a class's inclusive ranges with every legacy-canonicalization case
 * partner of any member, then coalesce (so `[À-Ý]/i` also matches `à-ý`,
 * `[Σ]/i` also matches `σ`/`ς`, …). Folding happens BEFORE the CLASS op
 * applies negation, so `[^a]/i` correctly excludes both `a` and `A`.
 */
export function foldClassRangesLegacy(ranges: Ranges): Ranges {
  const folded = [...ranges];
  for (let row = 0; row < CASE_PAIR_RUNS.length; row += 4) {
    const [start, count, stride, distance] = CASE_PAIR_RUNS.slice(row, row + 4) as [number, number, number, number];
    const end = start + (count - 1) * stride;
    for (const range of ranges)
      folded.push(
        ...images(range, start, end, stride, distance),
        ...images(range, start + distance, end + distance, stride, -distance),
      );
  }
  return coalesce(folded);
}
