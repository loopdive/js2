#!/usr/bin/env node
// (#40/#3773 standalone String case-mapping) Generate the Unicode simple,
// special, and context-property tables for `String.prototype.to{Upper,Lower}Case`
// used by the pure-Wasm native helpers under --target standalone/wasi, and the
// pairs of the RegExp flag `i`.
//
// Regenerate with a Node build carrying the pinned Unicode version.
// CI consumes the committed tables.
//
// Encoding:
//  - SIMPLE runs: a flat i32 array of [start, count, stride, delta] tuples,
//    sorted by `start`. Each tuple covers `count` code points beginning at
//    `start`, spaced `stride` apart (1 = contiguous, 2 = every-other — the
//    common Latin-Extended alternating even/odd case pairs), each mapping to
//    `cp + delta`. Binary-searchable by `start`.
//  - SPECIAL (1:N) entries: a flat i32 array of [cp, outLen, c0, c1, c2] (c2 = 0
//    when outLen < 3). These are the §SpecialCasing.txt unconditional full
//    mappings (e.g. U+00DF ß → "SS", U+0130 İ → "i̇"). All inputs + outputs are
//    BMP and outLen ≤ 3 (asserted below).
//  - PROPERTY ranges: flat [start,end] tuples for the Unicode `Cased` and
//    `Case_Ignorable` binary properties. `Final_Sigma` is the only
//    locale-insensitive conditional SpecialCasing rule and needs both.
//
//  - CASE PAIR runs (#9492): the same tuples for a RegExp's `i` flag. A character
//    and the one `delta` behind it are equal: in every pattern
//    (CASE_PAIR_RUNS), or under `u` and `v` alone (UNICODE_CASE_PAIR_RUNS).
//    Runs may overlap, for a character can be equal to several.
//
// Usage: node scripts/gen-case-tables.mjs  (writes src/shared/contracts/standalone-case-tables.ts)

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const outPath = join(here, "..", "src", "shared", "contracts", "standalone-case-tables.ts");

function simplePairs(which) {
  const pairs = [];
  for (let cp = 0; cp <= 0xffff; cp++) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue; // lone surrogates
    const s = String.fromCharCode(cp);
    const m = which === "upper" ? s.toUpperCase() : s.toLowerCase();
    if ([...m].length === 1) {
      const mc = m.codePointAt(0);
      if (mc !== cp) pairs.push([cp, mc - cp]);
    }
  }
  return pairs;
}

// (#5152) Supplementary-plane (astral) simple case pairs. The BMP scan above
// walks code UNITS, so U+10400 DESERET CAPITAL LONG I and friends were never
// mapped. Every astral mapping is a simple 1:1 whose image is itself astral —
// asserted below — so the UTF-16 length is unchanged and the two-pass length
// counting in `case-convert-native.ts` needs no adjustment.
function astralPairs(which) {
  const pairs = [];
  for (let cp = 0x10000; cp <= 0x10ffff; cp++) {
    const s = String.fromCodePoint(cp);
    const m = which === "upper" ? s.toUpperCase() : s.toLowerCase();
    const cps = [...m].map((c) => c.codePointAt(0));
    if (cps.length !== 1) throw new Error(`astral ${which} ${cp.toString(16)} outLen ${cps.length} != 1`);
    const mc = cps[0];
    if (mc === cp) continue;
    if (mc < 0x10000) throw new Error(`astral ${which} ${cp.toString(16)} maps into the BMP (${mc.toString(16)})`);
    pairs.push([cp, mc - cp]);
  }
  return pairs;
}

// The Wasm lookup binary-searches for the last start <= cp. Run spans must
// therefore be disjoint, including the gaps in alternating runs.
function encodeRuns(pairs) {
  const runs = [];
  for (let i = 0; i < pairs.length; ) {
    const [start, delta] = pairs[i];
    const stride = pairs[i + 1]?.[0] === start + 2 ? 2 : 1;
    let count = 1;
    while (i + count < pairs.length) {
      const [next, nextDelta] = pairs[i + count];
      if (next !== start + count * stride || nextDelta !== delta) break;
      count++;
    }
    runs.push([start, count, count === 1 ? 1 : stride, delta]);
    i += count;
  }
  return runs;
}

function specialEntries(which) {
  const out = [];
  for (let cp = 0; cp <= 0xffff; cp++) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    const s = String.fromCharCode(cp);
    const m = which === "upper" ? s.toUpperCase() : s.toLowerCase();
    const cps = [...m].map((c) => c.codePointAt(0));
    if (cps.length > 1) {
      if (cps.length > 3) throw new Error(`special ${which} ${cp} outLen ${cps.length} > 3`);
      if (cp > 0xffff || cps.some((c) => c > 0xffff)) throw new Error(`astral special ${which} ${cp}`);
      out.push([cp, cps.length, cps[0], cps[1], cps[2] ?? 0]);
    }
  }
  out.sort((a, b) => a[0] - b[0]);
  return out;
}

function propertyRanges(property) {
  const re = new RegExp(`\\p{${property}}`, "u");
  const ranges = [];
  let start = -1;
  let previous = -1;
  for (let cp = 0; cp <= 0x10ffff; cp++) {
    if (re.test(String.fromCodePoint(cp))) {
      if (start < 0) start = cp;
      previous = cp;
    } else if (start >= 0) {
      ranges.push([start, previous]);
      start = -1;
    }
  }
  if (start >= 0) ranges.push([start, previous]);
  return ranges;
}

/** Every two characters of which the `i` flag, with `flags`, takes one for the other, as runs of each distance. */
function casePairRuns(flags) {
  const lastCodePoint = flags === "u" ? 0x10ffff : 0xffff;
  const cased = [];
  for (let cp = 0; cp <= lastCodePoint; cp++) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    const s = String.fromCodePoint(cp);
    if (s.toLowerCase() !== s || s.toUpperCase() !== s) cased.push(s);
  }
  const text = cased.join("");
  const byDistance = new Map();
  for (const s of cased) {
    const cp = s.codePointAt(0);
    for (const [other] of text.matchAll(new RegExp(s, `gi${flags}`))) {
      const distance = other.codePointAt(0) - cp;
      if (distance <= 0) continue;
      if (!byDistance.has(distance)) byDistance.set(distance, []);
      byDistance.get(distance).push([cp, distance]);
    }
  }
  return [...byDistance.values()].flatMap(encodeRuns).sort((a, b) => a[0] - b[0] || a[3] - b[3]);
}

const unicodeVersion = "17.0";
if (process.versions.unicode !== unicodeVersion) {
  throw new Error(`String case tables require Unicode ${unicodeVersion}, found ${process.versions.unicode}`);
}

const upperRuns = encodeRuns(simplePairs("upper")).flat();
const lowerRuns = encodeRuns(simplePairs("lower")).flat();
const astralUpperRuns = encodeRuns(astralPairs("upper")).flat();
const astralLowerRuns = encodeRuns(astralPairs("lower")).flat();
const upperSpecial = specialEntries("upper").flat();
const lowerSpecial = specialEntries("lower").flat();
const casedRanges = propertyRanges("Cased").flat();
const caseIgnorableRanges = propertyRanges("Case_Ignorable").flat();
const casePairs = casePairRuns("");
const always = new Set(casePairs.map(String));
const unicodeCasePairs = casePairRuns("u").filter((run) => !always.delete(String(run)));
if (always.size > 0) throw new Error(`not equal under the u flag: ${[...always].join(" ")}`);

const banner =
  "// GENERATED by scripts/gen-case-tables.mjs — DO NOT EDIT BY HAND.\n" +
  "// Unicode simple + special case-mapping tables for the pure-Wasm\n" +
  "// String.prototype.to{Upper,Lower}Case helpers (#40, standalone/wasi),\n" +
  "// and the pairs of characters that a RegExp's `i` flag makes equal (#9492).\n" +
  `// Unicode ${unicodeVersion} simple, full and contextual case mappings.\n\n`;

// Pack the flat table into lines of at most 120 columns.
function emitTable(name, numbers) {
  const lines = [];
  let line = "";
  for (const value of numbers) {
    const item = `${value},`;
    if (line && line.length + 1 + item.length > 118) {
      lines.push(line);
      line = item;
    } else {
      line = line ? `${line} ${item}` : item;
    }
  }
  if (line) lines.push(line);
  return `// prettier-ignore\nexport const ${name}: readonly number[] = [\n  ${lines.join("\n  ")}\n];\n`;
}

const tables = [
  ["UPPER_CASE_RUNS", upperRuns],
  ["LOWER_CASE_RUNS", lowerRuns],
  ["ASTRAL_UPPER_CASE_RUNS", astralUpperRuns],
  ["ASTRAL_LOWER_CASE_RUNS", astralLowerRuns],
  ["UPPER_CASE_SPECIAL", upperSpecial],
  ["LOWER_CASE_SPECIAL", lowerSpecial],
  ["CASED_RANGES", casedRanges],
  ["CASE_IGNORABLE_RANGES", caseIgnorableRanges],
  ["CASE_PAIR_RUNS", casePairs.flat()],
  ["UNICODE_CASE_PAIR_RUNS", unicodeCasePairs.flat()],
];
const body = banner + tables.map(([name, numbers]) => emitTable(name, numbers)).join("\n");

writeFileSync(outPath, body);
console.log(
  `Wrote ${outPath}: upperRuns=${upperRuns.length / 4} lowerRuns=${lowerRuns.length / 4} ` +
    `astralUpperRuns=${astralUpperRuns.length / 4} astralLowerRuns=${astralLowerRuns.length / 4} ` +
    `upperSpecial=${upperSpecial.length / 5} lowerSpecial=${lowerSpecial.length / 5} ` +
    `casedRanges=${casedRanges.length / 2} caseIgnorableRanges=${caseIgnorableRanges.length / 2} ` +
    `casePairs=${casePairs.length} unicodeCasePairs=${unicodeCasePairs.length}`,
);
