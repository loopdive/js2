// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7896 — Math.sin, cos and tan from fdlibm. `tests/math-library.test.ts` compares the results with node over the
// whole input set; this file covers what the module state of the argument reduction adds: repeated and nested calls,
// calls from an argument's conversion, and which modules hold that state.
import { readFileSync, readdirSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { compile } from "../src/index.js";
import { mathGlobalsOf, mathLibraryClosure } from "../src/stdlib/math/index.js";
import { POW_STEPS } from "../src/stdlib/math/pow.js";
import { TRIG_STORAGE_FUNCTIONS } from "../src/stdlib/math/trig-storage.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;

/** Reductions of every kind: none, the short path, Payne and Hanek's with one, two and three digits of x. */
const INPUTS = [0.5, -2, 1.5707963267948966, 100, -823549.6, 2 ** 30, 1e10, -1e15, 1e22, -1.7976931348623157e308];

const NESTED = "Math.sin(Math.cos(Math.tan(x)))";
const MIXED = "Math.sin(x) * 1e9 + Math.cos(Math.sin(x) * 1e12) - Math.tan(x + Math.cos(x) * 1e8)";

describe("#7896 — calls that share the reduction's state agree with node", () => {
  it.each(["standalone", "wasi"] as const)("nested and mixed calls — %s", async (target) => {
    const source = `
export function nested(x: number): number { return ${NESTED}; }
export function mixed(x: number): number { return ${MIXED}; }
export function converted(x: number): number {
  const inner: any = { valueOf(): number { return Math.cos(x) * 1e10; } };
  return Math.sin(x) + Math.sin(inner) * Math.tan(x);
}`;
    const result = await compile(source, { target });
    expect(result.success, JSON.stringify(result.errors)).toBe(true);
    const { instance } = await WebAssembly.instantiate(
      result.binary,
      target === "wasi" ? { wasi_snapshot_preview1: new Proxy({}, { get: () => () => 0 }) } : {},
    );
    const { nested, mixed, converted } = instance.exports as Record<string, (x: number) => number>;
    const node = {
      nested: (x: number) => Math.sin(Math.cos(Math.tan(x))),
      mixed: (x: number) => Math.sin(x) * 1e9 + Math.cos(Math.sin(x) * 1e12) - Math.tan(x + Math.cos(x) * 1e8),
      converted: (x: number) => Math.sin(x) + Math.sin(Math.cos(x) * 1e10) * Math.tan(x),
    };
    for (const x of [...INPUTS, ...[...INPUTS].reverse()]) {
      expect(nested!(x), `nested ${x}`).toBe(node.nested(x));
      expect(mixed!(x), `mixed ${x}`).toBe(node.mixed(x));
      expect(converted!(x), `converted ${x}`).toBe(node.converted(x));
    }
  });

  it.each([
    [
      "nested, mixed and repeated calls",
      `var out = "", xs = [${INPUTS.join(", ")}];
for (var i = 0; i < xs.length; i++) { var x = xs[i]; out += ${NESTED} + "," + (${MIXED}) + "," + Math.sin(x) + "," + Math.sin(x) + ";"; }`,
    ],
    [
      "calls from the conversion of an argument, and through a value",
      `var out = "", sin = Math.sin;
var o = { valueOf: function () { out += "v"; return Math.cos(1e10) * 1e12; } };
var p = { valueOf: function () { out += "p"; return sin(o) * 1e9; } };
out += Math.tan(p) + "," + sin(p) + "," + Math.cos(p, out += "e") + "," + (Math.sin(1e22) + Math.sin(o) + Math.sin(1e22));`,
    ],
  ])("%s — Prepared", { timeout: SLOW }, async (_name, source) => {
    await agreesWithNode(source, true, runnerOptions());
  });

  it("a replaced Math.sin at zero is the live method — Prepared", { timeout: SLOW }, async () => {
    const source = 'Math.sin = function () { return 7; }; var out = "" + Math.sin(0) + Math.cos(0);';
    await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
  });
});

describe("#7896 — module state is held only by the modules that use it", () => {
  it("is reached by sin, cos and tan alone, each with every accessor", () => {
    for (const member of ["sin", "cos", "tan"])
      expect(mathLibraryClosure([member])).toEqual(expect.arrayContaining([...TRIG_STORAGE_FUNCTIONS]));
    const others = mathLibraryClosure(["exp", "log", "pow", "atan2", "asin", "acos", "log2", "log10", "sinh"]);
    expect(others.filter((fn) => TRIG_STORAGE_FUNCTIONS.includes(fn))).toEqual([]);
  });

  const tableLength = (functions: Parameters<typeof mathGlobalsOf>[0]) =>
    mathGlobalsOf(functions).flatMap((global) => (global.kind === "table" ? [global.values.length] : []))[0]!;
  const TRIG_TABLE = tableLength(TRIG_STORAGE_FUNCTIONS);
  const POW_TABLE = tableLength(POW_STEPS);
  const storageOf = (wat: string) => {
    const tablesOf = (length: number) => wat.match(new RegExp(`array\\.new_fixed \\S+ ${length}\\b`, "g"))?.length ?? 0;
    return {
      globals: wat.match(/\(global \$__math_\w+/g)?.length ?? 0,
      trigTables: tablesOf(TRIG_TABLE),
      powTables: tablesOf(POW_TABLE),
    };
  };

  // An ordinary module with top-level code seeds the whole `Math` namespace (#7897), so that row exports functions.
  const EXPORT = "export function f(x: number): number { return";
  it.each([
    [
      "the ordinary pipeline",
      (source: string) => compile(source, { target: "standalone", emitWat: true }),
      `${EXPORT} Math.sin(x) + Math.cos(x) + Math.tan(x) + Math.sin(x + 1); }`,
      `${EXPORT} Math.pow(x, 3.5) + Math.pow(x, 0.3); }`,
      `${EXPORT} Math.exp(x); }`,
    ],
    [
      "the Prepared path",
      (source: string) => compileAfterRpc(source, { ...runnerOptions(), emitWat: true }),
      "var a = Math.sin(3) + Math.cos(4) + Math.tan(5) + Math.sin(6);",
      "var a = Math.pow(3, 3.5) + Math.pow(4, 0.3);",
      "var a = Math.exp(3);",
    ],
  ])("is held once, and only when needed — %s", { timeout: SLOW }, async (_name, compileIn, trig, pow, none) => {
    for (const [source, storage] of [
      [trig, { globals: 4, trigTables: 1, powTables: 0 }],
      [pow, { globals: 1, trigTables: 0, powTables: 1 }],
      [none, { globals: 0, trigTables: 0, powTables: 0 }],
    ] as const) {
      const result = await compileIn(source);
      expect(result.success, JSON.stringify(result.errors)).toBe(true);
      expect(storageOf(result.wat)).toEqual(storage);
    }
  });
});

describe("#7896 — the notice of V8's ieee754.cc", () => {
  it("names every member whose module is ported from it", () => {
    const library = new URL("../src/stdlib/math/", import.meta.url);
    const ported = readdirSync(library)
      .map((file) => readFileSync(new URL(file, library), "utf8"))
      .filter((source) => source.includes("ported from V8's src/base/ieee754.cc"))
      .flatMap((source) => [...source.matchAll(/name: "Math_(\w+)"/g)].map((match) => `Math.${match[1]}`));
    expect(ported).toEqual(expect.arrayContaining(["Math.exp", "Math.sin", "Math.cos", "Math.tan"]));

    const notices = readFileSync(new URL("../THIRD_PARTY_NOTICES.md", import.meta.url), "utf8");
    const usedBy = notices.slice(notices.indexOf("Used by: `src/stdlib/math/`")).split("\n\n")[0]!;
    expect(ported.filter((member) => !usedBy.includes(`\`${member}\``))).toEqual([]);
  });
});
