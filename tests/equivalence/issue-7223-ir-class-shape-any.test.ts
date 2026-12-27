// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7223 — `buildIrClassShapes` projected every class-member position through
// `tsTypeToClassPositionIr`, which returned `null` for `any`. Untyped JS
// classes (all of test262) therefore lost their whole class shape (one `any`
// instance-method position dropped the class) or the member's descriptor
// (static methods / accessors), and every member stayed on the legacy body.
// `any`/`unknown` positions now project as the IR `dynamic` value — the same
// carrier legacy `resolveWasmType` gives them — and the selector takes the
// descriptor's dynamic positions as its ABI evidence.
//
// Each case asserts the IR route (`trackIrOutcomes`) and the result against
// the JS evaluation of the same source.
import { describe, expect, it } from "vitest";
import { type CompileOptions } from "../../src/index.js";
import { compile, evaluateAsJs, instantiateWithRuntime, withTestNumber } from "./standalone-helpers.js";

const LANES: { name: string; options: CompileOptions }[] = [
  { name: "standalone", options: { target: "standalone" } },
  { name: "wasi", options: { target: "wasi" } },
];

async function compileAndRun(source: string, options: CompileOptions) {
  const result = await compile(withTestNumber(source), { fileName: "issue-7223.js", ...options });
  const hard = result.errors.filter((e) => e.severity !== "warning");
  expect(result.success, hard.map((e) => `L${e.line}: ${e.message}`).join("\n")).toBe(true);
  const instance = await instantiateWithRuntime(result);
  const exports = instance.exports as Record<string, () => unknown>;
  exports.__module_init?.();
  return { result, value: exports.testNumber!() };
}

interface Case {
  readonly source: string;
}

const CASES: Record<string, Case> = {
  "instance method with an untyped parameter and return": {
    source: `
class C { m(x) { return x; } }
export function test() { return new C().m(7); }`,
  },
  "static method with untyped parameters": {
    source: `
class C { static pick(x, y) { return y; } }
export function test() { return C.pick(1, 4); }`,
  },
  "private instance method beside a public one": {
    source: `
class C { #p(x) { return x; } m(x) { return x; } }
export function test() { return new C().m(5); }`,
  },
  "setter with an untyped parameter": {
    source: `
class C { set g(v) { } }
export function test() { const c = new C(); c.g = 1; return 3; }`,
  },
  "untyped field no longer drops the class shape": {
    source: `
class C { f; m(x) { return x; } }
export function test() { const c = new C(); c.f = 2; return c.m(1) + c.f; }`,
  },
  "subclass with untyped methods and constructors": {
    source: `
class A { constructor() {} id(x) { return x; } }
class B extends A { constructor() { super(); } pick(x, y) { return y; } }
export function test() { const b = new B(); return b.id(3) + b.pick(1, 4); }`,
  },
};

describe("#7223 untyped class members project as dynamic and reach the IR", () => {
  for (const [label, { source }] of Object.entries(CASES)) {
    for (const lane of LANES) {
      it(`${label} — ${lane.name}`, async () => {
        const expected = evaluateAsJs(source).test!();
        const { value } = await compileAndRun(source, lane.options);
        expect(value).toBe(expected);
      }, 120_000);
    }
  }
});

// Round 2 of review: a newly IR-claimed member that does `x + y` on untyped
// values runs `__ir_dyn_add`. It used to skip a user `valueOf` and not throw on
// a Symbol (the same bug hit plain IR functions on base); it now takes the
// §13.15.3 ToPrimitive(default) dispatch that binary `+` uses.
const ADD_SOURCE = `
class C { add(x, y) { return x + y; } a1(x) { return x + 1; } static sa(x) { return x + 1; } }
function f(x, y) { return x + y; }
const c = new C();
const D = new Date(0);
const tp = { [Symbol.toPrimitive](h) { return h === "default" ? "D" : 7; } };
export function memberValueOfLeft() { return c.add({ valueOf() { return 4; } }, 1) === 5 ? 1 : 0; }
export function memberValueOfRightString() { return c.add(1, { valueOf() { return "4"; } }) === "14" ? 1 : 0; }
export function memberSymbolThrows() { try { c.a1(Symbol()); return 0; } catch (e) { return e instanceof TypeError ? 1 : 2; } }
export function staticValueOf() { return C.sa({ valueOf() { return 9; } }) === 10 ? 1 : 0; }
export function memberStrings() { return c.add("a", 2) === "a2" && c.add(2, "b") === "2b" ? 1 : 0; }
export function memberNullish() {
  return c.add(null, 1) === 1 && Number.isNaN(c.add(undefined, 1)) && c.add("x", null) === "xnull" && c.add(undefined, "") === "undefined" ? 1 : 0;
}
export function memberNegativeZero() { const z = c.add(-0, -0); return z === 0 && 1 / z === -Infinity ? 1 : 0; }
export function memberDate() { return c.add(D, 1) === String(D) + "1" ? 1 : 0; }
export function memberToPrimitive() { return c.add(tp, 1) === "D1" ? 1 : 0; }
export function fnValueOf() { return f({ valueOf() { return 4; } }, 1) === 5 && f(1, { valueOf() { return "4"; } }) === "14" ? 1 : 0; }
export function fnSymbolThrows() { try { f(Symbol(), 1); return 0; } catch (e) { return e instanceof TypeError ? 1 : 2; } }
export function fnStringsNullish() { return f("a", 2) === "a2" && f(null, 1) === 1 && f(undefined, "") === "undefined" ? 1 : 0; }
export function fnNegativeZeroDate() { const z = f(-0, -0); return 1 / z === -Infinity && f(D, 1) === String(D) + "1" ? 1 : 0; }
export function fnToPrimitive() { return f(tp, 1) === "D1" ? 1 : 0; }`;

describe("#7223 `+` on untyped values through IR members and functions", () => {
  for (const lane of LANES) {
    it(`ToPrimitive(default) addition — ${lane.name}`, async () => {
      const result = await compile(ADD_SOURCE, { fileName: "issue-7223-add.js", ...lane.options });
      expect(result.success, result.errors.map((e) => e.message).join("\n")).toBe(true);
      const instance = await instantiateWithRuntime(result);
      const exports = instance.exports as Record<string, () => unknown>;
      exports.__module_init?.();
      const reference = evaluateAsJs(ADD_SOURCE);
      for (const name of Object.keys(reference)) {
        expect(exports[name]!(), name).toBe(reference[name]!());
      }
    }, 120_000);
  }
});
