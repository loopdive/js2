// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9382) On the Prepared path a local's own value says whether it is a number or a boolean. TypeScript is not asked:
 * each program runs with its inferred types and with `any` in their place, and answers as the JS engine does.
 */
import { describe, expect, it, vi } from "vitest";
import * as programTypeChecker from "../src/checker/program-type-checker.js";
import {
  buildNumberProgram,
  expectedNumber,
  type NumberProgram,
  numberProgramSource,
} from "./helpers/number-programs.js";
import { untypedChecker } from "./helpers/untyped-checker.js";

const state = vi.hoisted(() => ({ untyped: false, asked: 0 }));
vi.mock("../src/checker/program-type-checker.js", async (original) => {
  const actual = await original<typeof programTypeChecker>();
  return {
    programTypeChecker: (program: Parameters<typeof actual.programTypeChecker>[0]) => {
      state.asked++;
      const checker = actual.programTypeChecker(program);
      return state.untyped ? untypedChecker(checker) : checker;
    },
  };
});

/** `body` ends with `out`, a list of what it saw. The program answers a hash of its text. */
const seen = (module: string, body: string): NumberProgram => [
  module,
  `const out = []; ${body}
   const text = out.join(); let hash = text.length;
   for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
   return hash;`,
];

const PROGRAMS: Readonly<Record<string, NumberProgram>> = {
  "an array of numbers and counters": [
    ``,
    `const f = []; for (let i = 0; i <= 200; i++) f.push(1);
     let c = 0; for (let i = 2; i <= 200; i++) if (f[i] === 1) { c++; for (let j = i * 2; j <= 200; j += i) f[j] = 0; }
     return c;`,
  ],
  "closures in an array": [
    `function adder(k) { return (x) => x + k; }`,
    `const fs = [adder(1), adder(2), adder(3)]; let s = 0; for (let i = 0; i < 50; i++) s = fs[i % 3](s) % 1003; return s;`,
  ],
  "a string that grows": [
    ``,
    `let s = ""; for (let i = 0; i < 60; i++) s += String.fromCharCode(97 + i % 26);
     let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
     const p = s.split("a"); return h + p.length + p.join("-").indexOf("z-b");`,
  ],
  "objects of a class": [
    `class Body { constructor(x, v) { this.x = x; this.v = v; } }`,
    `const all = [new Body(0, 1), new Body(3, 2)]; let e = 0;
     for (let t = 0; t < 9; t++) for (const b of all) { const d = b.x - t; const m = d * b.v; b.x += m / 8; e += m; }
     return e;`,
  ],
  "sums TypeScript has no type for": seen(
    ``,
    `const yes = out.length === 0; const a = yes + 5; const b = yes + yes; const c = -yes;
     out.push(a, typeof a, b, typeof b, c, typeof c);`,
  ),
  "numbers and booleans side by side": seen(
    ``,
    `const n = out.length + 2; const a = n > 1; const b = !n; const c = ~n; const d = "x".charCodeAt(9); const e = "a" in { a: 1 };
     let f = n > 1; if (n > 1) f = n > 5; const g = f;
     out.push(typeof a, a, typeof b, b, typeof c, c, typeof d, d, typeof e, e, typeof g, g, JSON.stringify({ a, c, g }));`,
  ),
  "locals that change their type": seen(
    `function id(x) { return x; }`,
    `let a = 1; a = id("s"); let b = true; b = id(4); let c = 1; const change = () => { c = "k"; }; change();
     let d = out.length === 0; d = 1; let e = 1; e = out.length === 0;
     out.push(typeof a, a, typeof b, b, typeof c, c, typeof d, d, typeof e, e);`,
  ),
  "sums TypeScript has no type for, then another type": seen(
    ``,
    `const yes = out.length === 0; let a = yes + 1; a = "s"; let b = yes + yes; const change = () => { b = "q"; }; change();
     let c = yes + 1; c = yes; let d = yes + 1; if (out.length > 5) d = null; let e = yes + 1; e += yes; e++;
     let f = yes ? yes + 1 : 1; f = "t"; let g = d; g = "u";
     out.push(typeof a, a, typeof b, b, typeof c, c, typeof d, d, typeof e, e, typeof f, f, typeof g, g);`,
  ),
  "a name in a pattern, then another type": seen(
    ``,
    `const yes = out.length === 0; let [a] = [yes + 5]; const first = a; a = "s"; let { b } = { b: yes + 1 }; const second = b; b = yes;
     out.push(typeof first, first, typeof a, a, typeof second, second, typeof b, b);`,
  ),
  "one of two values, of different types": seen(
    ``,
    `const yes = out.length === 0; let a = yes + 1; a = (yes + 1) && yes; let b = yes + 1; b = yes && (yes + 1);
     let c = yes + 1; c = (yes - 1) || "s"; let d = yes + 1; d = (yes + 1) && null; let e = yes + 1; e = (yes + 1) && yes && "s";
     let f = 1; f = (yes + 1) && "s"; let g = 1; g = (yes + 1) ?? yes; let h = yes; h = (yes + 1) && yes;
     out.push(typeof a, a, typeof b, b, typeof c, c, typeof d, d, typeof e, e, typeof f, f, typeof g, g, typeof h, h);`,
  ),
  "what may be missing": seen(
    `const list = [1, 2, 3], floats = new Float64Array(2);`,
    `const a = list[7]; const b = floats[9]; const c = [].pop(); const d = floats[1]; const n = list.length > 2 ? 1 : undefined;
     const u = list.find((x) => x > 8); const z = null; var late; const w = late; late = 3;
     out.push(typeof a, typeof b, typeof c, typeof d, typeof n, typeof u, typeof z, typeof w, typeof late);`,
  ),
  "values of other kinds": seen(
    `const big = 5n;`,
    `const a = big * 2n; const b = new Number(3); const c = Symbol.iterator; const d = "1" * 1; const e = "1" + 1;
     let s = "1"; const f = s++; const g = out.length === 0 && 5; const h = out.length > 0 || 5; const i = out.length === 0 ? 1 : true;
     out.push(typeof a, typeof b, typeof c, typeof d, typeof e, typeof f, typeof g, typeof h, typeof i);`,
  ),
};

describe.each([
  ["wasmgc", false],
  ["wasmgc", true],
  ["linear", true],
] as const)("the answers on %s, untyped: %s", (backend, untyped) => {
  it.each(Object.entries(PROGRAMS))("%s", async (_name, program) => {
    const source = numberProgramSource(program);
    Object.assign(state, { untyped, asked: 0 });
    expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
    expect(state.asked).toBeGreaterThan(0);
  });
});
