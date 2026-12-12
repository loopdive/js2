#!/usr/bin/env node
// (#40/#3773 standalone String case-mapping) Generate the Unicode simple,
// special, and context-property tables for `String.prototype.to{Upper,Lower}Case`
// used by the pure-Wasm native helpers under --target standalone/wasi.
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
// Usage: node scripts/gen-case-tables.mjs  (writes src/shared/contracts/standalone-case-tables.ts)

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import * as hosted from "../src/shared/contracts/hosted-case-tables.ts";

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

const banner =
  "// GENERATED by scripts/gen-case-tables.mjs — DO NOT EDIT BY HAND.\n" +
  "// Unicode simple + special case-mapping tables for the pure-Wasm\n" +
  "// String.prototype.to{Upper,Lower}Case helpers (#40, standalone/wasi).\n" +
  `// Unicode ${unicodeVersion} simple, full and contextual case mappings.\n\n`;

// Copy consecutive identical rows from the frozen host data. Only rows that
// differ for the standalone Unicode version need their own numeric literals.
function emitTable(name, numbers, width) {
  const base = hosted[name];
  if (base.length === numbers.length && base.every((v, i) => v === numbers[i])) {
    return `export const ${name} = host.${name};\n`;
  }
  const slots = new Map();
  for (let i = 0; i < base.length; i += width) slots.set(base.slice(i, i + width).join(","), i);
  const chunks = [];
  for (let i = 0; i < numbers.length; ) {
    const row = numbers.slice(i, i + width);
    const start = slots.get(row.join(","));
    if (start === undefined) {
      chunks.push(row.join(", "));
      i += width;
      continue;
    }
    let size = width;
    while (
      i + size < numbers.length &&
      start + size < base.length &&
      numbers.slice(i + size, i + size + width).every((v, k) => v === base[start + size + k])
    )
      size += width;
    chunks.push(`...host.${name}.slice(${start}, ${start + size})`);
    i += size;
  }
  return `// prettier-ignore\nexport const ${name}: readonly number[] = [\n  ${chunks.join(",\n  ")},\n];\n`;
}

const tables = [
  ["UPPER_CASE_RUNS", upperRuns, 4],
  ["LOWER_CASE_RUNS", lowerRuns, 4],
  ["ASTRAL_UPPER_CASE_RUNS", astralUpperRuns, 4],
  ["ASTRAL_LOWER_CASE_RUNS", astralLowerRuns, 4],
  ["UPPER_CASE_SPECIAL", upperSpecial, 5],
  ["LOWER_CASE_SPECIAL", lowerSpecial, 5],
  ["CASED_RANGES", casedRanges, 2],
  ["CASE_IGNORABLE_RANGES", caseIgnorableRanges, 2],
];
const body =
  banner +
  'import * as host from "./hosted-case-tables.js";\n\n' +
  tables.map(([name, numbers, width]) => emitTable(name, numbers, width)).join("\n");

writeFileSync(outPath, body);
console.log(
  `Wrote ${outPath}: upperRuns=${upperRuns.length / 4} lowerRuns=${lowerRuns.length / 4} ` +
    `astralUpperRuns=${astralUpperRuns.length / 4} astralLowerRuns=${astralLowerRuns.length / 4} ` +
    `upperSpecial=${upperSpecial.length / 5} lowerSpecial=${lowerSpecial.length / 5} ` +
    `casedRanges=${casedRanges.length / 2} caseIgnorableRanges=${caseIgnorableRanges.length / 2}`,
);
