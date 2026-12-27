// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10016: one instruction stores what a loop fills or copies. Each program runs compiled and in the JS engine. */
import { describe, expect, it } from "vitest";
import { annotateIr } from "../scripts/annotate-ir.mts";
import { expected, runAll } from "./helpers/number-vector-programs.js";

const ARRAYS = `const A = new Int32Array(200); const LESS = new Int32Array(90); const BYTES = new Uint8Array(200);
const SIGNED = new Int8Array(200); const WORDS = new Int16Array(200); const HALVES = new Uint16Array(200);
const BITS = new Uint32Array(200); const FLOATS = new Float32Array(200); const DOUBLES = new Float64Array(200);
const OTHER = new Float64Array(200); const CLEAR = new Int32Array(200);
const PLACES = new Int32Array([0, 1, 17, 40, 63, 64, 89, 90, 91, 150, 199, 200, 201, -1, -70, 2147483647, -2147483648, 2147483600]);
const ENDS = new Float64Array([150.5, 70]);
let passed = 0;
function reset() {
  passed = 0;
  for (let i = 0; i < 200; i++) {
    const x = Math.imul(i + 3, 40503);
    A[i] = x; BYTES[i] = x; SIGNED[i] = x; WORDS[i] = x; HALVES[i] = x; BITS[i] = -x; CLEAR[i] = x;
    FLOATS[i] = x / 7; DOUBLES[i] = x / 3; OTHER[i] = -x / 9;
    if (i < 90) LESS[i] = x;
  }
}
function hash() {
  let h = 7;
  for (let i = 0; i < 200; i++) {
    h = (h * 31 + A[i] + BYTES[i] * 3 + SIGNED[i] * 5 + WORDS[i] * 7 + HALVES[i] * 11 + (BITS[i] | 0) + CLEAR[i]) | 0;
    if (1 / DOUBLES[i] < 0) h = (h + 13) | 0;
    if (1 / FLOATS[i] < 0) h = (h + 17) | 0;
    h = (h * 31 + ((FLOATS[i] * 4) | 0) + ((DOUBLES[i] * 8) | 0) + ((OTHER[i] * 16) | 0)) | 0;
    if (i < 90) h = (h * 31 + LESS[i]) | 0;
  }
  return h;
}
`;

/** Runs each loop from each place `a` to each place `b` that a short loop reaches, with each other place as `c`. */
const sourceOf = (loops: readonly string[]): string =>
  loops.reduce(
    (source, loop, index) => `${source}
function store${index}(x, y, z) { const a = x | 0; const b = y | 0; const c = z | 0; ${loop} }
export function run${index}() {
  let h = 7;
  for (let i = 0; i < PLACES.length; i++) for (let j = 0; j < PLACES.length; j++) {
    if (PLACES[j] - PLACES[i] > 500 || PLACES[j] === 2147483647) continue;
    for (let k = i & 1; k < PLACES.length; k += 2) {
      reset();
      store${index}(PLACES[i], PLACES[j], PLACES[k]);
      h = (h * 33 + hash() + passed) | 0;
    }
  }
  return h;
}
`,
    ARRAYS,
  );

const upTo = (statement: string): string => `for (let i = a; i < b; i++) ${statement}`;

const FILLS: Readonly<Record<string, string>> = {
  "a value": upTo("A[i] = c;"),
  zeros: upTo("DOUBLES[i] = 0;"),
  "minus zero": upTo("DOUBLES[i] = -0;") + upTo("FLOATS[i] = -0;"),
  "a fraction": upTo("FLOATS[i] = c / 7;"),
  "the low bits": upTo("BYTES[i] = c;") + upTo("SIGNED[i] = c;") + upTo("WORDS[i] = c;"),
  "a value that is computed in the loop": upTo("A[i] = (c ^ b) + 3;"),
  "the last place included": "const n = b & 127; for (let i = a & 31; i <= n; i++) A[i] = 5;",
  "a loop that begins at the start": "if (b < 300) for (let i = 0; i < b; i++) A[i] = 5;",
  "a whole array": "for (let i = 0; i < A.length; i++) A[i] = c;",
  "places behind the counter": upTo("A[c + i] = 5;"),
  "places in front of the counter": upTo("A[i - c] = 5;"),
  "places that start again at the other end of int32": upTo("A[(c + i) | 0] = 5;"),
  "places from several numbers": upTo("DOUBLES[c + i - a] = 5;"),
  "places that wrap twice": upTo("A[(c + i + 2147483647) | 0] = 5;"),
  "a while loop": "let i = a; while (i < b) { A[i] = 5; i++; }",
  "a counter that is read behind the loop": "let i = a; for (; i < b; i++) A[i] = 5; passed = i;",
  "a loop in a loop": "for (let k = 0; k < 2; k++) for (let i = a; i < b; i++) A[i + k * 90] = k;",
};

const COPIES: Readonly<Record<string, string>> = {
  "from another array": upTo("A[i] = CLEAR[i] | 0;"),
  "from a shorter array": upTo("A[i] = LESS[i] | 0;"),
  "to other places": upTo("A[c + i] = CLEAR[i] | 0;"),
  "from other places": upTo("A[i] = CLEAR[c + i] | 0;"),
  "within an array": upTo("A[i] = A[c + i] | 0;"),
  "within an array, up": upTo("A[c + i] = A[i] | 0;"),
  "within an array, by one": upTo("A[i + 1] = A[i] | 0;") + upTo("BYTES[i] = BYTES[i + 1] | 0;"),
  "signed bytes": upTo("SIGNED[i] = SIGNED[i + c] | 0;"),
  "bytes to signed ones": upTo("SIGNED[i] = BYTES[i + c] | 0;"),
  "signed bytes to others": upTo("BYTES[i] = SIGNED[i + c] | 0;"),
  "words of 16 bits": upTo("WORDS[i] = HALVES[c + i] | 0;") + upTo("HALVES[i] = WORDS[i] | 0;"),
  doubles: "for (let i = 0; i < DOUBLES.length; i++) DOUBLES[i] = OTHER[i];",
  floats: "for (let i = 3; i < FLOATS.length; i++) FLOATS[i - 3] = FLOATS[i];",
};

/** Loops that go on one by one. */
const ONE_BY_ONE: Readonly<Record<string, string>> = {
  "places from a sum that starts again": upTo("A[((c + i) | 0) - a] = 5;"),
  "a test of another number": upTo("if ((i >>> 0) < 90) A[i] = 5;"),
  "a bound that may lie at the end of int32": "for (let i = a; i <= b; i++) A[i] = 5;",
  "a store behind the step": "let i = a; while (i < b) { i++; A[i] = 5; }",
  "a copy to where the counter was": "let i = a; while (i < b) { const j = i; i++; A[j] = CLEAR[i] | 0; }",
  "bytes that lose bits": upTo("BYTES[i] = (BYTES[i] << 28) >> 24;") + upTo("BYTES[i] = (BYTES[i] << 24) >> 28;"),
  "words in bytes": upTo("BYTES[i] = HALVES[i] | 0;"),
  "places that round": upTo("A[i + 9007199254740992 - 9007199254740992] = 5;"),
  "a fraction as the bound": "const end = ENDS[c & 1]; for (let i = 0; i < end; i++) A[i] = 5;",
  "a bound that goes down": "for (let i = a & 63; i < 199 - i; i++) A[i] = 5;",
  "a condition that writes": "for (let i = a; ((passed = i), i < b); i++) A[i] = 5;",
  "the counter as the value": upTo("A[i] = i;"),
  "a step of two": "for (let i = a; i < b; i += 2) A[i] = 5;",
  "a counter that goes down": "for (let i = b; i > a; i--) A[i] = 5;",
  "every other place": upTo("A[i + i] = 5;"),
  "places that go down": upTo("A[c - i] = 5;"),
  "two stores": upTo("{ A[i] = 5; CLEAR[i] = 6; }"),
  "a sum of the element": upTo("A[i] = CLEAR[i] + 1;"),
  "elements of another size": upTo("BYTES[i] = WORDS[i] | 0;"),
  "elements that are converted": upTo("A[i] = FLOATS[i] | 0;"),
  "an element that stays": upTo("A[i] = CLEAR[c] | 0;"),
  "another count": upTo("{ A[i] = 5; passed = passed + 1; }"),
  "a condition that changes": upTo("if (i & 1) A[i] = 5;"),
  "a bound that moves": "let n = b; for (let i = a; i < n; i++) { A[i] = 5; if (i === c) n = i; }",
  "a way out": upTo("{ if (i === c) break; A[i] = 5; }"),
  "an element that a place comes from": upTo("A[CLEAR[i] & 127] = 5;"),
};

const BACKENDS = [
  ["wasmgc", "standalone"],
  ["linear", "linear"],
] as const;

describe.each([
  ["fills", FILLS, "buffer.fill"],
  ["copies", COPIES, "buffer.copy"],
  ["keeps", ONE_BY_ONE, undefined],
] as const)("#10016 %s", (_, loops, operation) => {
  const source = sourceOf(Object.values(loops));
  const names = Object.keys(loops);
  const byName = (answers: readonly unknown[]) =>
    Object.fromEntries(names.map((name, index) => [name, answers[index]]));

  it.each(BACKENDS)("on %s", async (backend, target) => {
    const ir = annotateIr("main.js", source, backend);
    const found = names.map(
      (_, index) => ir.match(new RegExp(`func @store${index}\\([^]*?//\\| }`))![0].match(/buffer\.(fill|copy)/)?.[0],
    );
    expect(byName(found)).toEqual(byName(names.map(() => operation)));
    const runs = names.map((_, index) => `run${index}`);
    expect(byName((await runAll(source, runs, target)).values)).toEqual(
      byName(runs.map((run) => expected(source, run))),
    );
  });
});
