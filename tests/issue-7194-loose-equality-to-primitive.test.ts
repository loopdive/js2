// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7194 — loose `==` and `!=` between an object and a primitive: ToPrimitive on the object (§7.2.14 steps 11 and 12).
// Every row is checked against Node running the same source.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { assembleOriginalHarness } from "./test262-original-harness.js";
import { parseMeta } from "./test262-runner.js";
import { allAnswers } from "./helpers/both-answers.js";

type Target = "standalone" | "wasi";
type Result = Awaited<ReturnType<typeof compile>>;

const CARRIERS = [
  "{}",
  "{ valueOf: function () { return 2; } }",
  '{ toString: function () { return "2"; } }',
  "[2]",
  "function () {}",
  "new Number(2)",
  'new String("2")',
  "new Boolean(true)",
  "null",
  "undefined",
  '"2"',
  "2",
  "true",
];
const LITERALS = ["2", "0", '"2"', '""', '"[object Object]"', "true", "false", "null", "undefined"];
const SECONDS = ["2", '"2"', "true", "null", "undefined", "{}"];

/** One function per comparison form; the unit under test is the function, its operand a carrier. */
const FORMS = LITERALS.flatMap((lit) => [`c == ${lit}`, `${lit} == c`, `c != ${lit}`]);

function switchOf(name: string, values: readonly string[]): string {
  return `/** @param {number} i */\nfunction ${name}(i) { switch (i) { ${values.map((v, i) => `case ${i}: return ${v};`).join(" ")} } }`;
}

/**
 * The matrix as one module: `cell(form, carrier)` and `pair(carrier, second,
 * reversed)`, each answering 1 / 0. Every form function is first called with a
 * string and a number (as the #7194 matrix does), so its parameter is a carrier.
 */
const MATRIX_SOURCE = [
  switchOf("mk", CARRIERS),
  switchOf("mk2", SECONDS),
  ...FORMS.map((form, i) => `function form${i}(c) { return ${form}; }\nform${i}("x"); form${i}(1);`),
  `function both(c, d) { return c == d; }\nboth("x", 1); both(1, "x");`,
  `/** @param {number} f @param {number} i */\nexport function cell(f, i) { var c = mk(i); switch (f) { ${FORMS.map((_, i) => `case ${i}: return form${i}(c) ? 1 : 0;`).join(" ")} } return -1; }`,
  `/** @param {number} i @param {number} j @param {number} rev */\nexport function pair(i, j, rev) { var c = mk(i); var d = j < 0 ? c : mk2(j); return (rev ? both(d, c) : both(c, d)) ? 1 : 0; }`,
].join("\n");

interface MatrixExports {
  cell(f: number, i: number): number;
  pair(i: number, j: number, rev: number): number;
}

function nodeMatrix(): MatrixExports {
  return new Function(`${MATRIX_SOURCE.replace(/^export /gm, "")}\nreturn { cell, pair };`)() as MatrixExports;
}

async function instantiate(result: Result, target: Target): Promise<WebAssembly.Instance> {
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  let imports = (result.importObject ?? {}) as WebAssembly.Imports;
  if (target === "wasi") {
    const { WASI } = await import("node:wasi");
    imports = { ...imports, wasi_snapshot_preview1: new WASI({ version: "preview1" }).wasiImport };
  }
  const { instance } = await WebAssembly.instantiate(result.binary, imports);
  (result.importObject as { __setInstance?: (i: WebAssembly.Instance) => void } | undefined)?.__setInstance?.(instance);
  return instance;
}

function compileJs(source: string, target: Target): Promise<Result> {
  return compile(source, {
    fileName: "test.js",
    allowJs: true,
    skipSemanticDiagnostics: true,
    target,
  });
}

function answer(run: () => number): string {
  try {
    return String(run());
  } catch (e) {
    return e instanceof WebAssembly.RuntimeError ? "trap" : "throw";
  }
}

/** Every matrix cell whose answer differs from node's, as `label: got → want`. */
function mismatches(wasm: MatrixExports, node: MatrixExports): string[] {
  const out: string[] = [];
  CARRIERS.forEach((carrier, i) => {
    FORMS.forEach((form, f) => {
      const got = answer(() => wasm.cell(f, i));
      const want = answer(() => node.cell(f, i));
      if (got !== want) out.push(`(${form.replace("c", carrier)}): ${got} → ${want}`);
    });
    for (let j = -1; j < SECONDS.length; j++) {
      for (const rev of [0, 1]) {
        const got = answer(() => wasm.pair(i, j, rev));
        const want = answer(() => node.pair(i, j, rev));
        const second = j < 0 ? "<same>" : SECONDS[j];
        if (got !== want) out.push(`pair(${carrier}, ${second}${rev ? ", reversed" : ""}): ${got} → ${want}`);
      }
    }
  });
  return out;
}

describe("#7194 — carrier loose equality matrix against node", () => {
  const node = nodeMatrix();

  it("standalone: every cell answers as node", async () => {
    const result = await compileJs(MATRIX_SOURCE, "standalone");
    const wasm = (await instantiate(result, "standalone")).exports as unknown as MatrixExports;
    expect(mismatches(wasm, node)).toEqual([]);
  }, 120_000);

  it("wasi: every cell answers as node", async () => {
    const result = await compileJs(MATRIX_SOURCE, "wasi");
    const wasm = (await instantiate(result, "wasi")).exports as unknown as MatrixExports;
    expect(mismatches(wasm, node)).toEqual([]);
  }, 120_000);
});

describe("#7194 — ToPrimitive is applied exactly when the spec says", () => {
  const SOURCE = `
function f(a, b) { return a == b; }
function g(a, b) { return a != b; }
f("x", 1); f(1, "x"); g("x", 1);
export function noCallAgainstNullishOrObject() {
  var calls = 0;
  var o = { valueOf: function () { calls++; return 2; } };
  var r = f(o, null) || f(undefined, o) || f(o) || f({}, o) || g(o, undefined) === false;
  return r ? -1 : calls;
}
export function oneCallPerComparison() {
  var calls = 0;
  var o = { valueOf: function () { calls++; return 2; } };
  return f(o, 2) && f("2", o) && !g(o, 2) ? calls : -1;
}
export function throwingValueOfPropagates() {
  var t = { valueOf: function () { throw new RangeError("v"); } };
  try { f(t, 1); return 0; } catch (e) { return e instanceof RangeError ? 1 : 2; }
}
export function throwingValueOfReversed() {
  var t = { valueOf: function () { throw new RangeError("v"); } };
  try { g(1, t); return 0; } catch (e) { return e instanceof RangeError ? 1 : 2; }
}
export function toStringAfterObjectValueOf() {
  var b = { valueOf: function () { return {}; }, toString: function () { return "7"; } };
  return f(b, 7) && f("7", b) ? 1 : 0;
}
export function bothObjectResultsIsTypeError() {
  var b = { valueOf: function () { return {}; }, toString: function () { return {}; } };
  try { f(b, 1); return 0; } catch (e) { return e instanceof TypeError ? 1 : 2; }
}
export function symbolToPrimitive() {
  var tp = {}; tp[Symbol.toPrimitive] = function (hint) { return hint === "default" ? 3 : 4; };
  return f(tp, 3) && !g(3, tp) ? 1 : 0;
}
export function symbolResultIsCompared() {
  var s = Symbol("k");
  var tp = {}; tp[Symbol.toPrimitive] = function () { return s; };
  return f(tp, s) && f(Object(s), s) ? 1 : 0;
}
export function dateUsesToString() {
  var d = new Date(0);
  return f(d, d.toString()) && !f(d, 0) ? 1 : 0;
}
export function objectsCompareByIdentity() {
  var a = [2], b = [2];
  return f(a, a) && !f(a, b) && g(a, b) ? 1 : 0;
}`;
  const expected = new Function(`${SOURCE.replace(/^export /gm, "")}
return { noCallAgainstNullishOrObject, oneCallPerComparison, throwingValueOfPropagates, throwingValueOfReversed,
  toStringAfterObjectValueOf, bothObjectResultsIsTypeError, symbolToPrimitive, symbolResultIsCompared,
  dateUsesToString, objectsCompareByIdentity };`)() as Record<string, () => number>;

  it("node agrees with every row", () => {
    expect(Object.values(expected).map((row) => row())).toEqual([0, 3, 1, 1, 1, 1, 1, 1, 1, 1]);
  });

  it("standalone: the same answers", async () => {
    const result = await compileJs(SOURCE, "standalone");
    const exports = (await instantiate(result, "standalone")).exports as Record<string, () => number>;
    for (const [name, row] of Object.entries(expected)) expect(answer(exports[name]!), name).toBe(String(row()));
  }, 120_000);
});

describe("#7194 — a script var compared in top-level code", () => {
  const BODY = `var o = {};
var r1 = (o == 1); var r2 = (o != "[object Object]"); var r3 = (o != true);
if (r1 !== false || r2 !== false || r3 !== true) throw new Test262Error("o");`;

  it("node agrees", () => {
    expect(() => new Function("Test262Error", BODY)(Error)).not.toThrow();
  });

  it("standalone", async () => {
    const source = `/*---\ndescription: 7194 module-init\n---*/\n${BODY}\n`;
    const result = await compile(assembleOriginalHarness(source, parseMeta(source) as never).primary.source, {
      fileName: "test.js",
      allowJs: true,
      skipSemanticDiagnostics: true,
      deferTopLevelInit: true,
      target: "standalone",
    });
    const instance = await instantiate(result, "standalone");
    expect(() => (instance.exports.__module_init as () => void)()).not.toThrow();
  }, 120_000);
});

describe("#7194 — a native Map.get result under loose equality", () => {
  const SOURCE = `
const m = new Map<string, any>();
m.set("a", { valueOf() { return 1; } });
m.set("b", [2]);
export function eqA(): number { return m.get("a") == 1 ? 1 : 0; }
export function neB(): number { return m.get("b") != "2" ? 1 : 0; }`;

  it("standalone: the object value is reduced with ToPrimitive", async () => {
    const result = await compile(SOURCE, { fileName: "test.ts", target: "standalone" });
    const exports = (await instantiate(result, "standalone")).exports as Record<string, () => number>;
    expect([exports.eqA!(), exports.neB!()]).toEqual([1, 0]);
  }, 120_000);
});

it("#7194 — an array, a function, a Date, a Map and an Error against a primitive", async () => {
  const { js2, node } = await allAnswers(`
    function f(a: any, b: any) { return a == b; }
    export function number() { return f(3, 2) || f("2", 2); }
    export function object() { return f({}, 2); }
    export function array() { return f([2], 2); }
    export function func() { return f(() => 1, 2); }
    export function date() { return f(new Date(5), 5); }
    export function map() { return f(new Map(), 2); }
    export function error() { return f(new Error("m"), "Error: m"); }`);
  expect(js2).toEqual(node);
});
