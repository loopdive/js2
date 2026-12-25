// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9156) On the IR path an exported function answers the value it returns, not the type the checker infers for it. */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

type Api = Record<string, (...args: unknown[]) => unknown>;

async function load(source: string, options: { fileName?: string; hostBridge?: "off"; target?: "linear" } = {}) {
  const result = await compile(source, { ir: true, fileName: "input.js", skipSemanticDiagnostics: true, ...options });
  expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  return { raw: instance.exports as Api, api: wrapCompiledExports(result, instance) as Api };
}

const RETYPED = `var x = 1; x = "one";
var s = 0; s += "ab";
var z = 1; z = true;
let last = 0;
const state = { v: 1 }; state.v = "member";
const box = { get v() { let y = 1; y = "getter"; return y; } };
class A { m() { let y = 1; y = "method"; return y; } }
const arrow = () => { let y = 1; y = "arrow"; return y; };
export function local() { let y = 1; y = "one"; return y; }
export function variable() { return x; }
export function compound() { return s; }
export function toBoolean() { return z; }
export function store(v) { last = v; }
export function stored() { return last; }
export function throughCall() { const a = arrow(); return a; }
export function conditional() { return s ? x : 2; }
export function sum() { return x + 1; }
export function member() { return state.v; }
export function getter() { return box.v; }
export function method() { return new A().m(); }
export { arrow };`;

const ANSWERS = {
  local: "one",
  variable: "one",
  compound: "0ab",
  toBoolean: true,
  throughCall: "arrow",
  conditional: "one",
  sum: "one1",
  member: "member",
  getter: "getter",
  method: "method",
  arrow: "arrow",
};

/** Another function, member or element stored where the checker still sees the first one: all answer "x". */
const REPLACED = `function first() { return 1; } first = () => "x";
let second = () => 1; second = () => "x";
const object = { m() { return 1; } }; object.m = () => "x";
class Proto { m() { return 1; } } Proto.prototype.m = function () { return "x"; };
class Base { w = 1; m() { return 1; } ask() { return this.m(); } field() { return this.w; } }
class Derived extends Base { w = "x"; m() { return "x"; } }
const a = { v: 1 }; [a.v] = ["x"];
const b = { v: 1 }; ({ z: b.v } = { z: "x" });
const c = { v: 1 }; for (c.v of ["x"]);
const d = { v: 1 }; d["v"] = "x";
const e = { v: 1 }; Object.assign(e, { v: "x" });
export function functionDeclaration() { return first(); }
export function functionVariable() { return second(); }
export function method() { return object.m(); }
export function prototypeMethod() { return new Proto().m(); }
export function overriddenMethod() { return new Derived().ask(); }
export function overriddenField() { return new Derived().field(); }
export function arrayPattern() { return a.v; }
export function objectPattern() { return b.v; }
export function loopTarget() { return c.v; }
export function literalKey() { return d["v"]; }
export function assigned() { return e.v; }
export let exported = () => 1; exported = () => "x";`;

/** Functions of numbers, in every form that the question follows. */
const NUMBERS = `const data = [1, 2, 3];
const counter = { n: 0 };
class Point { x = 1; add(d: number) { this.x += d; return this.x; } }
const point = new Point();
enum E { A = 3 }
const [first, second] = data;
const short = { first, own: () => 1 };
class Private { #n = 0; up() { this.#n++; return this.#n; } }
abstract class Shape { abstract sides(): number; twice() { return this.sides() * 2; } }
class Square extends Shape { sides() { return 4; } }
const apply = (f: (n: number) => number) => f(2);
export function loop() { let t = 0; for (let i = 0; i < data.length; i++) t += data[i]; return t; }
export function each() { let t = 0; for (const v of data) t += v; return t; }
export function count() { counter.n += 2; counter.n++; return counter.n; }
export function field(d: number) { return point.add(d); }
export function builtIn(n: number) { return Math.max(n, 3) + "abc".length + Number("4"); }
export function logical(n: number) { return n || 7; }
export function constant() { return E.A; }
export function compare(n: number) { return n > 3 && !(n === 5); }
export function pattern() { return first + second + short.first + short.own(); }
export function inPlace() { return (() => 1)() + new Private().up(); }
export function inherited() { return new Square().twice(); }
export function callback() { return apply((n) => n); }
export function mapped() { return new Map([["a", 1]]).get("a")!; }`;

describe("#9156 results of exported functions on the IR path", () => {
  it.each([undefined, "linear"] as const)(
    "gives JavaScript the value of a retyped variable (target: %s)",
    async (target) => {
      const { api } = await load(RETYPED, target && { target });
      expect(Object.fromEntries(Object.keys(ANSWERS).map((name) => [name, api[name]!()]))).toEqual(ANSWERS);
      api.store!("text");
      expect(api.stored!()).toBe("text");
    },
    60_000,
  );

  it("keeps functions of numbers free of the bridge", async () => {
    const { raw, api } = await load(NUMBERS, { fileName: "input.ts" });
    expect(Object.keys(raw).filter((name) => name.startsWith("__js2b_"))).toEqual([]);
    expect([api.loop!(), api.each!(), api.count!(), api.field!(4), api.builtIn!(4)]).toEqual([6, 6, 3, 5, 11]);
    expect([api.logical!(0), api.constant!(), api.compare!(4)]).toEqual([7, 3, 1]);
    expect([api.pattern!(), api.inPlace!(), api.inherited!(), api.callback!(), api.mapped!()]).toEqual([5, 2, 8, 2, 1]);
  }, 60_000);

  it("sees functions and members that were replaced", async () => {
    const { api } = await load(REPLACED);
    const names = [...REPLACED.matchAll(/export (?:function|let) (\w+)/g)].map(([, name]) => name!);
    expect(names.map((name) => [name, api[name]!()])).toEqual(names.map((name) => [name, "x"]));
  }, 60_000);

  it("keeps JavaScript functions with JSDoc types free of the bridge", async () => {
    const { raw, api } = await load(`function Counter() { this.n = 1; }
      const counter = new Counter();
      /** @param {number} a */ export function plus(a) { return a + 1; }
      /** @returns {number} */ export function written() { let y = 1; y = "7"; return y; }
      export function field() { return counter.n; }`);
    expect(Object.keys(raw).filter((name) => name.startsWith("__js2b_"))).toEqual([]);
    expect([api.plus!(1), api.written!(), api.field!()]).toEqual([2, 7, 1]);
  }, 60_000);

  it("takes a written result as the interface, and numbers only without the bridge", async () => {
    const source = "let y: any = 1; y = '7'; export function f(): number { return y; }";
    expect((await load(source, { fileName: "input.ts" })).api.f!()).toBe(7);
    const retyped = "let y = 1; y = '7'; export function f() { return y; }";
    expect((await load(retyped, { hostBridge: "off" })).raw.f!()).toBe(7);
    expect((await load(retyped)).raw.f!()).toBe(7);
  }, 60_000);
});
