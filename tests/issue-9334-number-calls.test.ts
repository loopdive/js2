// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9334) A call of the built-in `Number` answers a number, and so may a function that another module declares. */
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";

type Target = "standalone" | "linear";
const TARGETS: readonly Target[] = ["standalone", "linear"];

/** What `run(5)` answers, and the size of the module, for a JavaScript module behind the typed entry of a benchmark. */
async function built(module: string, target: Target, others: Readonly<Record<string, string>> = {}) {
  const { files, entry } = typedEntryProgram(module, [{ name: "run", arity: 1 }]);
  const program = { files: { ...files, ...others }, entry };
  const result = await compilePreparedBenchmark(program, { target, optimizeLevel: 3 });
  if (!result.ok) throw new Error(result.error);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  return { value: (instance.exports.run as (n: number) => number)(5), size: result.binary.length };
}

const ADD_ONE = "function addOne(x) { return x + 1; }";

/** The entry is one of three modules, or `run` itself makes the number. Each took thousands of bytes. */
const SMALL: Readonly<Record<string, readonly [string, number, Readonly<Record<string, string>>?]>> = {
  "a loop": ["export function run(n) { let s = 0; for (let i = 0; i < n; i++) s = s + i; return s; }", 10],
  "an array": [
    `export function run(n) {
      const a = []; for (let i = 0; i < n; i++) a.push(i);
      let s = 0; for (let i = 0; i < n; i++) s = s + a[i];
      return s;
    }`,
    10,
  ],
  "a sum with a function of another module": [
    `import { twice } from "./lib.mjs"; export function run(n) { return Number(1) + twice(n); }`,
    11,
    { "lib.mjs": "export function twice(n) { return n * 2; }" },
  ],
  "a renamed function that a third module passes on": [
    `import { double } from "./lib.mjs"; export function run(n) { return Number(1) + double(n); }`,
    11,
    {
      "lib.mjs": 'export { twice as double } from "./twice.mjs";',
      "twice.mjs": "function by2(n) { return n * 2; } export { by2 as twice };",
    },
  ],
};

/** Each stays as Node answers it: the call may answer no number, or the binding may change. */
const DYNAMIC: Readonly<Record<string, readonly [string, number, Readonly<Record<string, string>>?]>> = {
  "a local function Number": [
    `${ADD_ONE} export function run(n) { const Number = (x) => "s" + x; return addOne(Number(n)) === "s51" ? 1 : 0; }`,
    1,
  ],
  "a Number another module overwrites": [
    `import { replaceNumber } from "./lib.mjs"; ${ADD_ONE}
     export function run(n) { replaceNumber(); return addOne(Number(n)) === "s51" ? 1 : 0; }`,
    1,
    { "lib.mjs": 'export function replaceNumber() { globalThis.Number = (x) => "s" + x; }' },
  ],
  "an imported typed array": [
    `import { a } from "./lib.mjs"; ${ADD_ONE}
     export function run(n) { return addOne(a[1]) * 10 + (addOne(a[9]) !== addOne(a[9]) ? 1 : 0) + addOne(a.x).length; }`,
    64,
    { "lib.mjs": 'export const a = new Float64Array(3); a[1] = 5; a.x = "no";' },
  ],
  "Number of an object and of nothing": [
    `${ADD_ONE} export function run(n) { return addOne(Number({ valueOf: () => "3" })) * 10 + addOne(Number()); }`,
    41,
  ],
  "a variable its own module changes": [
    `import { k, set } from "./lib.mjs"; ${ADD_ONE}
     export function run(n) { const before = addOne(k); set("7"); return before * 100 + (addOne(k) === "71" ? 1 : 0); }`,
    201,
    { "lib.mjs": "export let k = 1; export function set(v) { k = v; }" },
  ],
  "a function of another module that may answer nothing": [
    `import { some } from "./lib.mjs"; ${ADD_ONE}
     export function run(n) { return addOne(some(n)) * 10 + (addOne(some(0)) !== addOne(some(0)) ? 1 : 0); }`,
    61,
    { "lib.mjs": "export function some(n) { return n ? n : undefined; }" },
  ],
};

describe.each(TARGETS)("#9334 numbers behind a typed entry, %s", (target) => {
  it.each(Object.entries(SMALL))("%s needs no dynamic values", async (_, [module, value, others]) => {
    const { value: answer, size } = await built(module, target, others);
    expect(answer).toBe(value);
    // With the dynamic values it is 4,000 bytes on standalone, and 7,000 on linear memory.
    expect(size).toBeLessThan(target === "standalone" ? 1_000 : 2_500);
  });

  it.each(Object.entries(DYNAMIC))("%s", async (_, [module, value, others]) => {
    expect((await built(module, target, others)).value).toBe(value);
  });
});
