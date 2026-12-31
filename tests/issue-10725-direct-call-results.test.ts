// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10725: a direct call gives a value of the type that the declaration answers with, whatever its own code knows of it. */
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { HOST_CLOCK } from "./helpers/prepared-stdout.js";

/** The recursion goes on with a member that the analysis has no type for, so the code that a direct call runs answers any value. */
const recursive = (result: string, last: string) =>
  `function find(node) { if (node.value > 3) return find(node.next); if (node.value > 1) return ${result}; return ${last}; }`;
const NODE = `{ value: n, next: { value: 2 } }`;

const PROGRAMS: readonly (readonly [name: string, source: string])[] = [
  [
    "a number for a local",
    `${recursive("node.value | 0", "7")} export function run(n) { var h = 0; h = find(${NODE}); return h; }`,
  ],
  [
    "a number for a local in a loop",
    `${recursive("node.value | 0", "7")} export function run(n) { let h = 0; for (let i = 0; i < 3; i++) h = h * 2 + (h = find(${NODE})); return h; }`,
  ],
  [
    "a number for a variable that a closure changes",
    `${recursive("node.value | 0", "7")} export function run(n) { let h = 0; const set = () => { h = find(${NODE}); }; set(); return h; }`,
  ],
  [
    "a number that a function returns, alone and as one of two",
    `${recursive("node.value | 0", "7")} function one(n) { return find(${NODE}); } function two(n) { return n > 1 ? find(${NODE}) : 0.5; }
     export function run(n) { let h = one(n); h = h * 2 + two(n); return h; }`,
  ],
  [
    "undefined on one way, which stays the dynamic value",
    `${recursive("node.value | 0", "undefined")} export function run(n) { let h = 0; h = find(${NODE}); return h === undefined ? -1 : h; }`,
  ],
];

describe.each(["standalone", "linear"] as const)("#10725 results of direct calls, %s", (target) => {
  it.each(PROGRAMS)("%s", async (_name, source) => {
    const result = await compilePreparedBenchmark(typedEntryProgram(source, [{ name: "run", arity: 1 }]), { target });
    if (!result.ok) throw new Error(result.error);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource), HOST_CLOCK);
    const expected = new Function(`${source.replace("export ", "")} return run;`)() as (n: number) => number;
    for (const n of [0, 2, 9]) expect((exports.run as typeof expected)(n)).toBe(expected(n));
  });
});
