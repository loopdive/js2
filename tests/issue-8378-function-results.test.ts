// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8378 — a local that starts as a Number or Boolean takes the result of the function it calls: it stays typed where
// that function is proven to answer a number (#9987: a nested one too, #9018: whatever type it declares), and widens to
// the dynamic value where it is not.
import { expect, it } from "vitest";
import { compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { requiredPreparedAbortBodies } from "../src/test262/test262-prepared-entry.js";

const NUMERIC = "export function g(x) { return x * 2; }";
const TYPED = "export function g(x: number): number { return x * 2; }";

// Each entry throws unless it answers what node answers; `r` is the local whose slot types the last column lists. A
// number needs no slot: the passes turn it into values (#9053).
const ROWS: readonly (readonly [
  name: string,
  extension: string,
  module: string,
  entry: string,
  slots: readonly string[],
])[] = [
  [
    "an annotated nested function",
    ".ts",
    "",
    `function f(n: number): number { function g(x: number): number { return x * 2; } let r = 0; r = g(n); r += g(1); return r; }
    if (f(5) !== 12) throw 1;`,
    [],
  ],
  [
    "an annotated nested function in a loop and as an argument",
    ".ts",
    "",
    `function f(n: number): number { function g(x: number): number { return x * x; }
      let r = 0; for (let i = 0; i < n; i++) r = r + g(i); r = g(r); return r; }
    if (f(4) !== 196) throw 1;`,
    [],
  ],
  [
    "an annotated nested function that answers a Boolean",
    ".ts",
    "",
    `function f(n: number): boolean { function odd(x: number): boolean { return x % 2 === 1; } let r = false; r = odd(n); return r; }
    if (f(5) !== true || f(4) !== false) throw 1;`,
    // Only numbers are proven, and a declared type is a hint (#9018).
    ["eqref"],
  ],
  [
    "an imported JavaScript function that computes a number",
    ".js",
    NUMERIC,
    `import { g } from "./m.js"; function f(n) { let r = 0; for (let i = 0; i < n; i++) r += g(i); r = g(r); return r; }
    if (f(4) !== 24) throw 1;`,
    [],
  ],
  [
    "an imported JavaScript function under another name",
    ".js",
    "function q(x) { return x & 7; } export { q as g };",
    `import { g as z } from "./m.js"; function f(n) { let r = 0; r = z(n); r -= z(1); return r; } if (f(13) !== 4) throw 1;`,
    [],
  ],
  [
    "an imported annotated function",
    ".ts",
    TYPED,
    `import { g } from "./m.js"; function f(n: number): number { let r = 0; r = g(n); r += g(r); return r; } if (f(3) !== 18) throw 1;`,
    [],
  ],
  [
    "an imported function that returns its argument",
    ".js",
    "export function g(x) { return x; }",
    `import { g } from "./m.js"; function f(n) { let r = 0; r = g(n); r += g("b"); return r; } if (f(2) !== "2b") throw 1;`,
    ["eqref"],
  ],
  [
    "a nested function without annotations",
    ".js",
    "",
    `function f(n) { function g(x) { return x; } let r = 0; r = g(n); r += g("b"); return r; } if (f(2) !== "2b") throw 1;`,
    ["eqref"],
  ],
  [
    "a function no source declares",
    ".js",
    "",
    `function f() { const b = ((x) => x * 2).bind(null, 4); let r = 0; r += b(); return r; } if (f() !== 8) throw 1;`,
    // Of any type, and no slot either: what the call does is known (#9857).
    [],
  ],
];

it.each(ROWS)(
  "#8378 — a local takes the result of %s",
  async (_name, extension, module, entry, slots) => {
    const files = { [`./e${extension}`]: entry, ...(module === "" ? {} : { [`./m${extension}`]: module }) };
    const options = { ...runnerOptions(), fileName: undefined, scriptGoal: false, emitWat: true };
    const result = await compileMultiAfterRpc(files, `./e${extension}`, options);
    expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const { exports } = instantiatePreparedArtifact(result).instance;
    (exports.__module_init as () => void)();
    expect([...result.wat!.matchAll(/\(local \$\$slot_r (\w+)\)/g)].map(([, type]) => type)).toEqual(slots);
  },
  120_000,
);
