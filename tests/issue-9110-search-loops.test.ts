// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9110: on linear memory, a loop that looks for the place of a key in an `Int32Array` compares 16 elements at once. */
import { describe, expect, it } from "vitest";
import { annotateIr } from "../scripts/annotate-ir.mts";
import { expected, runAll } from "./helpers/number-vector-programs.js";

/** Each search starts at `i`, goes to about `n` and compares with `key`; `base` is a multiple of 5. */
const FUNCTION = (search: string): string =>
  `function find(from, to, value, start) { let i = from | 0; const n = to | 0; const key = value | 0; const base = start | 0; ${search} return i; }`;

const MODULE = `const DATA = new Int32Array(100); const SHORT = new Int32Array(16); const TINY = new Int32Array(15);
const WORDS = new Uint32Array(100); const BYTES = new Uint8Array(100); const OTHER = new Int32Array(100);
let limit = 0;
function next(x) { return (Math.imul(x, 1103515245) + 12345) & 2147483647; }
function fill(seed, usual, rare) {
  let x = seed | 0;
  for (let i = 0; i < 100; i++) {
    x = next(x);
    const value = (x >> 8) % rare === 0 ? ((x >> 16) % 7) - 3 : usual;
    DATA[i] = value; WORDS[i] = value; BYTES[i] = value; OTHER[i] = value + (i & 1);
    if (i < 16) SHORT[i] = value;
    if (i < 15) TINY[i] = value;
  }
  limit = seed * 9;
  return 0;
}
`;

const UP: Record<string, string> = {
  "<": "while (i < n && DATA[i] < key) i++;",
  "<=": "while (i < n && DATA[i] <= key) i++;",
  ">": "while (i < n && DATA[i] > key) i++;",
  ">=": "while (i < n && DATA[i] >= key) i++;",
  "the key on the left": "while (i < n && key > DATA[i]) i++;",
  "the last place included": "while (i <= n && i < 120 && DATA[i] < key) i++;",
  "the bound on the left": "while (n > i && DATA[i] < key) i++;",
  "the bound behind the comparison": "while (i < 120 && DATA[i] < key && i < n) i++;",
  "a sum as the bound": "while (i + 3 < n && i < 120 && DATA[i] < key) i++;",
  "a fraction as the bound": "const half = n / 2; while (i < half && i < 120 && DATA[i] < key) i++;",
  "a fraction as the bound, included": "const half = n / 2; while (i <= half && i < 120 && DATA[i] < key) i++;",
  "a bound that may be missing": "const end = DATA[n + 60]; while (i < end && i < 120 && DATA[i] < key) i++;",
  "a node of an index": "while (i < n && DATA[base * 15 + i] < key) i++;",
  "an index that may leave int32": "while (i < n && DATA[base * 1000000000 + i] < key) i++;",
  "an index that goes down": "while (i < n && DATA[n - i] < key) i++;",
  "a for loop": "for (; i < n && DATA[i] < key; i++) {}",
  "a condition that stays": "while (base > 0 && i < n && DATA[i] < key) i++;",
  "as many elements as one step takes": "while (i < n && SHORT[i] < key) i++;",
  "words that are small": "while (i < n && (WORDS[i] | 0) < key) i++;",
  "a key from the buffer": "const pivot = DATA[base] | 0; while (i < n && DATA[i] <= pivot) i++;",
};

const DOWN: Record<string, string> = {
  "down to zero": "while (i >= 0 && DATA[i] > key) i--;",
  "down to zero, mirrored": "while (0 <= i && key < DATA[i]) i--;",
  "down to a bound": "while (i > n && DATA[i] <= key) i--;",
  "down in a node": "while (i >= 0 && DATA[base * 15 + i] >= key) i--;",
  "down, and up in the buffer": "while (i >= 0 && DATA[60 - i] < key) i--;",
};

/** Searches that go on one by one. */
const ONE_BY_ONE: Record<string, string> = {
  "a constant": "while (i < n && DATA[i] < 40) i++;",
  "a constant with a name": "const forty = 40; while (i < n && DATA[i] < forty) i++;",
  equality: "while (i < n && DATA[i] === key) i++;",
  bytes: "while (i < n && BYTES[i] < key) i++;",
  "fewer elements than one step takes": "while (i < n && TINY[i] < key) i++;",
  "a step of two": "while (i < n && DATA[i] < key) i += 2;",
  "every other element": "while (i < n && DATA[i + i] < key) i++;",
  "a sum of the element": "while (i < n && DATA[i] + 1 < key) i++;",
  "two arrays": "while (i < n && DATA[i] < OTHER[i]) i++;",
  "two comparisons": "while (i < n && DATA[i] < key && OTHER[i] < key) i++;",
  "either of two conditions": "while (i < n && (DATA[i] < key || i === base)) i++;",
  "another index that is tested": "while (i < n && i < 90 && DATA[i] < key && DATA[i + 1] !== undefined) i++;",
  "a bound that moves too": "while (i + i < n + i && DATA[i] < key) i++;",
  "a test behind the body": "do i++; while (i < n && DATA[i] < key);",
  "an element that is stored": "while (i < n && DATA[i] < key) { DATA[i + 1] = i; i++; }",
  "a variable that changes": "let last = 0; while (i < n && DATA[i] < key) { last = i; i++; } i = i + last;",
};

const SEARCHES = { ...UP, ...DOWN, ...ONE_BY_ONE };

const irOf = (search: string, backend: "wasmgc" | "linear"): string =>
  annotateIr(
    "main.js",
    `${MODULE}${FUNCTION(search)}\nexport function run() { fill(3, 5, 9); return find(1, 2, 3, 0) + find(60, 30, 4, 5); }`,
    backend,
  );

describe("#9110 compares many elements at once", () => {
  it.each(Object.entries({ ...UP, ...DOWN }))("for %s", (_, search) => {
    expect(irOf(search, "linear")).toContain("buffer.matches");
  });
  it.each(Object.entries(ONE_BY_ONE))("but not for %s", (_, search) => {
    expect(irOf(search, "linear")).not.toContain("buffer.matches");
  });
  it("nor on WasmGC, whose vectors hold no elements of an array", () => {
    expect(irOf(UP["<"]!, "wasmgc")).not.toContain("buffer.matches");
  });
});

/** Every start and end, with the elements that fail at many places. */
const besideOthers = (search: string, k: number): string =>
  `${FUNCTION(search).replace("find", `find${k}`)}
function all${k}() {
  let h = 0;
  for (let seed = 1; seed < 9; seed++) {
    fill(seed, seed * 3, seed < 7 ? seed * 5 + 1 : 1000);
    for (let from = 0; from < 100; from += 3) {
      for (let to = 0; to < 5; to++) {
        const key = seed * 3 + (to % 3) - 1;
        h = (Math.imul(h, 31) + find${k}(from - 2, from + to * 9 - 6, key, (to % 3) * 5)) | 0;
      }
    }
    h = (Math.imul(h, 31) + find${k}(seed, 100, 2147483647, 0) + find${k}(99, -1, -2147483648, 0)) | 0;
  }
  return h;
}
export function p${k}() { return all${k}(); }
`;

it.each(["standalone", "linear"] as const)("#9110 finds the place that the JS engine finds, on %s", async (target) => {
  const names = Object.keys(SEARCHES);
  const source = MODULE + Object.values(SEARCHES).map(besideOthers).join("");
  const entries = names.map((_, k) => `p${k}`);
  const { values } = await runAll(source, entries, target);
  const byName = (answers: readonly number[]) => Object.fromEntries(names.map((name, k) => [name, answers[k]]));
  expect(byName(values)).toEqual(byName(entries.map((entry) => expected(source, entry))));
});
