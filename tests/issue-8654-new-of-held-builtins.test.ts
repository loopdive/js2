// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8654 — a realm constructor read as a value is constructed and called through that value on the Prepared path: the
// keyed collections, RegExp, Promise, Array, the Errors, Date, the buffers and Proxy, as String was before (#8142).
import { describe, expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import type { WasmModule } from "../src/ir/types.js";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  preparedOptions,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { counter } from "./helpers/prepared-wasm-counter.js";

const SLOW = 300_000;
/** `withWrong` once: these programs hold many built-ins, so each compile is slow. */
const agrees = (body: string, withWrong = false) => agreesWithNode(body, withWrong, runnerOptions(), freshRealmOut);

describe("#8654 `new` of a value holding a realm constructor", () => {
  it(
    "constructs the keyed collections, with and without entries, from the program's first statement on",
    () =>
      agrees(
        `var M = Map, first = new M([[1, 2]]);
var make = function (u) { return new u(); }, from = function (u, a) { return new u(a); }, key = {};
var out = [first.get(1), make(Map).size, make(Set).size, from(Map, [[1, 2], [3, 4]]).get(3), from(Map, null).size,
  from(Set, [1, 2, 2]).size, from(Set, new Set([5])).has(5), from(Map, new Map([[1, 7]])).get(1),
  from(WeakMap, [[key, 3]]).get(key), from(WeakSet, [key]).has(key), make(Map) instanceof Map,
  Object.getPrototypeOf(make(Set)) === Set.prototype].join("|");
try { from(Map, [1]); } catch (e) { out += "|" + (e instanceof TypeError); }
try { from(Set, 1); } catch (e) { out += "|" + (e instanceof TypeError); }
var add = Set.prototype.add, added = 0;
Set.prototype.add = function (v) { added++; return add.call(this, v); };
from(Set, [1, 2]);
out += "|" + added;`,
        true,
      ),
    SLOW,
  );

  it(
    "passes every argument to Array, Date, RegExp, Promise and the Errors",
    () =>
      agrees(`var one = function (u, a) { return new u(a); }, two = function (u, a, b) { return new u(a, b); };
var many = function (u) { return new u(1, 2, 3, 4, 5, 6); }, ran = 0;
one(Promise, function (resolve, reject) { ran = typeof resolve + typeof reject; });
var r = two(RegExp, "a+", "i"), e = two(TypeError, "m", { cause: 4 }), g = two(AggregateError, [1, 2], "n");
var nan = one(Date, undefined).getTime();
var out = [one(Array, 3).length, one(Array, "x")[0], two(Array, 7, 8)[1], many(Array).join(), one(Array, undefined).length,
  one(Date, 5).getTime(), one(Date, one(Date, 9)).getTime(), nan !== nan,
  many(Date).getTime() - new Date(1, 2, 3, 4, 5, 6).getTime(), r.test("xAAy"), r.flags, ran, e.message, e.cause,
  e instanceof TypeError, g.errors.length, g.message, one(Error, undefined).hasOwnProperty("message")].join("|");
try { one(Array, -1); } catch (x) { out += "|" + (x instanceof RangeError); }
try { one(Promise); } catch (x) { out += "|" + (x instanceof TypeError); }
try { one(RegExp, "("); } catch (x) { out += "|" + (x instanceof SyntaxError); }`),
    SLOW,
  );

  it(
    "constructs a buffer, a view and a proxy, and leaves the other callees as they were",
    () =>
      agrees(`var one = function (u, a) { return new u(a); }, two = function (u, a, b) { return new u(a, b); };
function F(a) { this.a = a; }
var b = one(ArrayBuffer, 8), o = {}, all = [Map, Error, Array];
var out = [b.byteLength, one(DataView, b).byteLength, two(Proxy, { x: 3 }, {}).x, one(F, 4).a, one(String, "ab").length,
  one(Object, o) === o, typeof one(Number, 4)].join("|");
[1, null, undefined, "x", {}, () => 1, Math.max, Array.isArray, Symbol].forEach(function (u) {
  try { one(u, 1); out += "|no"; } catch (e) { out += "|" + (e instanceof TypeError); }
});`),
    SLOW,
  );
});

describe("#8654 the Errors, whose shared arm converts the message once", () => {
  it(
    "makes the called Error, with its message, cause and prototype",
    () =>
      agrees(`var make = function (C, m, o) { return new C(m, o); }, throwing = { toString: function () { throw 5; } };
var all = [Error, TypeError, RangeError, SyntaxError, EvalError, URIError, ReferenceError], out = "";
all.forEach(function (C) {
  var e = make(C, { toString: function () { return "q"; } }, { cause: 3 });
  out += [e.name, e.message, e.cause, e instanceof C, Object.getPrototypeOf(e) === C.prototype,
    make(C).hasOwnProperty("message"), make(C, "m", {}).hasOwnProperty("cause")].join() + "|";
  try { make(C, throwing); } catch (x) { out += x === 5; }
});`),
    SLOW,
  );
});

describe("#8654 a program holds the constructions only where it constructs through a value", () => {
  const held = async (source: string): Promise<boolean> => {
    const { success, binary } = await compileAfterRpc(source, preparedOptions());
    expect(success).toBe(true);
    return Buffer.from(binary).includes("__held_construct");
  };
  const program = (code: string) => `var top = [1].length, k = [Map, Error, Array]; ${code}
export function run() { return top; }`;

  it.each([
    ["instanceof a parameter", `var is = function (x, C) { return x instanceof C; }; is(k, Map);`],
    ["a source function", `var F = function () {}, G = class {}; function H() {} new F(); new G(); new H();`],
    ["a realm constructor by name", `new Map([[1, 2]]); new Error("x");`],
    ["Reflect.construct of a source function", `Reflect.construct(function () {}, []);`],
    [
      "Reflect.construct with a newTarget",
      `var c = function (f) { Reflect.construct(function () {}, [], f); }; c(Map);`,
    ],
    ["a local that holds one constructor", `var f = function (m) { var C = RangeError; return new C(m); }; f("m");`],
    [
      "a captured const that does",
      `var f = function (m) { const C = Map, g = () => C; return [g, new C(m)]; }; f([[1, 2]]);`,
    ],
    ["a member no one writes a constructor to", `var d = new Date(5); try { new d.toString(); } catch (e) {}`],
    ["a member written with a function", `var o = {}; o.F = function () {}; new o.F();`],
    ["a literal", `var x = null; try { new x(); } catch (e) {} try { Reflect.construct({}, []); } catch (e) {}`],
  ])("none for %s", async (_, code) => expect(await held(program(code))).toBe(false), SLOW);

  it.each([
    ["a parameter", `var n = function (C) { return new C(); }; n(Map);`],
    ["an element", `new k[0]();`],
    ["a function's name that is written", `function F() {} F = Map; new F();`],
    [
      "a name one scope gives a function and another a value",
      `function F() {} var n = function (F) { new F(); }; n(Map);`,
    ],
    ["a member written with one", `var f = function (o) { o.F = function () {}; o.F = Map; new o.F(); }; f({});`],
    ["a member a literal spells", `var o = { F: Map }; new o.F();`],
    ["a member of a computed name", `var o = {}, n = "F"; o[n] = Map; new o.F();`],
    ["the constructor member", `var m = new Map(); new m.constructor();`],
    ["a top-level name of one constructor", `var C = Map; new C();`],
    [
      "a variable another function writes",
      `var f = function () { var C = Map; (() => { C = Set; })(); new C(); }; f();`,
    ],
    ["a name in a with body", `var o = { C: Map }; var f = function () { const C = Set; with (o) new C(); }; f();`],
    ["a loop's binding", `for (var C of k) new C();`],
    ["Reflect.construct as a value", `var c = Reflect.construct; c(k[0], []);`],
  ])("one for %s", async (_, code) => expect(await held(program(code))).toBe(true), SLOW);
});

describe("#8654 the cost of `new` of a source function", () => {
  it(
    "asks whether the callee is a source constructor, once, and neither the shared function nor another test",
    async () => {
      const news = 50;
      const emission = vi.spyOn(emitter, "emitBinary");
      const { success } = await compileAfterRpc(
        `var held = [Map, Error], F = function (a) { this.a = a; }, make = function (C) { return new C(1); }, sum = 0;
for (var i = 0; i < ${news}; i++) sum += make(F).a;
if (sum !== ${news}) throw 1;`,
        runnerOptions(),
      );
      expect(success).toBe(true);
      const mod = structuredClone(emission.mock.calls.at(-1)?.[0] as WasmModule);
      emission.mockRestore();
      const tests = ["is-source-constructor", "is-constructor", "has-source-closure-layout", "__held_construct"];
      const present = tests.filter((suffix) => {
        const fn = mod.functions.find(({ name }) => name?.endsWith(suffix));
        fn?.body.unshift(...counter(mod, suffix));
        return fn !== undefined;
      });
      const binary = Uint8Array.from(emitter.emitBinary(mod));
      const exports = new WebAssembly.Instance(new WebAssembly.Module(binary)).exports;
      (exports.__module_init as () => void)();
      expect(present).toContain("is-source-constructor");
      for (const name of present)
        expect([name, (exports[name] as WebAssembly.Global).value]).toEqual([
          name,
          name === "is-source-constructor" ? news : 0,
        ]);
    },
    SLOW,
  );
});

describe("#8654 a callee the source shows", () => {
  it(
    "constructs a local, a name given twice, a member and a value of an outer `with` as node does",
    () =>
      agrees(`var o = { K: Set }, T = Map, later = {};
var local = function () { var C = RangeError; return new C("m"); };
var captured = function () { const C = Set, g = () => C; return new C().size === 0 && g() === Set; };
var twice = function (b) { var C = Map; if (b) { var C = Set; } return new C() instanceof Set; };
var block = function (a) { for (var i = 0; i < 2; i++) { const C = Array; if (i) return new C(a); } };
var within = function (K) { with (o) { return new K([1, 1]).size; } };
function L() { this.n = 7; }
var swap = new L(L = Array);
later.K = function () { this.n = 1; };
var before = new later.K().n;
later.K = Map;
var out = [local().message, captured(), twice(true), block(3).length, within(Map), new T([[3, 4]]).get(3),
  swap.n, new L(4).length, before, new later.K([[5, 6]]).get(5), new o.K([1]).size].join("|");
try { new (new Date(5)).toString(); } catch (e) { out += "|" + (e instanceof TypeError); }`),
    SLOW,
  );

  it(
    "leaves a function without [[Construct]] its TypeError where the program holds constructors",
    () =>
      agrees(`var make = function (u, a) { return new u(a); }, out = make(Map, [[1, 2]]).get(1);
class K { constructor(a) { this.a = a; } }
[() => 1, { m() {} }.m, function* () {}, Math.max, Symbol, BigInt, make.bind(null).call, 3].forEach(function (u) {
  try { make(u, 1); out += "|no"; } catch (e) { out += "|" + (e instanceof TypeError); }
});
out += "|" + make(K, 3).a + "|" + make(K.bind(null, 4)).a + "|" + make(function () { return Map; }, 1).name;`),
    SLOW,
  );
});

describe("#8654 a call without `new`, and Reflect.construct", () => {
  it(
    "calls: a TypeError where the constructor needs `new`, a value from Error, Array and RegExp",
    () =>
      agrees(`var call = function (u, a) { return u(a); }, none = function (u) { return u(); }, re = /a/;
var made = (function (u) { return new u(); })(Map);
var many = function (u) { return u(1, undefined, 3, 4, 5); }, T = { E: Error, A: Array, M: Map };
var out = [made.size, call(RangeError, "z") instanceof RangeError, call(RangeError, "z").message, none(Error).message, none(Array).length,
  call(Array, 3).length, many(Array).length, 1 in many(Array), many(Array)[4], call(RegExp, "b").test("abc"),
  call(RegExp, re) === re, ["a", "b"].map(Error)[1].message, T.E("ab").message, T.A(1, 2, 3).length,
  Array.apply(null, [1, 2, 3, 4]).length].join("|");
[Map, Set, WeakMap, WeakSet, Promise, ArrayBuffer, DataView, Proxy].forEach(function (u) {
  try { call(u, []); out += "|no"; } catch (e) { out += "|" + (e instanceof TypeError); }
});
try { T.M(); } catch (e) { out += "|" + (e instanceof TypeError); }`),
    SLOW,
  );

  it(
    "calls one by its own call or apply, as an array callback, or by the name given it, in a program without `new` of a value",
    () =>
      agrees(`var E = RangeError, A;
A = Array;
function Mine(m) { this.message = Error.call(this, m).message; }
Mine.prototype = Object.create(Error.prototype);
var out = [new Mine("abc").message, new Mine("d") instanceof Error, Array.apply(null, [1, 2, 3]).length,
  Array.apply(null, Array(4)).length, ["a", "bb"].map(Error)[1].message, RegExp.call(null, "a+").test("caa"),
  E("m") instanceof RangeError, A(3).length].join("|");`),
    SLOW,
  );

  it(
    "constructs a held constructor over Reflect.construct's list, a bound one's too",
    () =>
      agrees(`var make = function (u, a) { return Reflect.construct(u, a); };
var out = [make(Map, [[[1, 2]]]).get(1), make(Array, [1, 2, 3]).length, make(Array, [4]).length, make(Array, []).length,
  make(Date, [7]).getTime(), make(Error, ["m", { cause: 3 }]).cause, make(String, ["abc"]).length,
  make(Map.bind(null, [[1, 3]]), []).get(1)].join("|");
[1, {}, () => 1, Math.max].forEach(function (u) {
  try { make(u, []); out += "|no"; } catch (e) { out += "|" + (e instanceof TypeError); }
});
try { make(Map, 1); } catch (e) { out += "|" + (e instanceof TypeError); }`),
    SLOW,
  );
});

describe("#8654 what stays an abort by name", () => {
  it.each([
    [
      "a RegExp of an unknown pattern where the program names Symbol",
      `var s = Symbol("q"), make = function (u, a) { return new u(a); }; make(RegExp, "a");`,
      "RegExp through a value: dynamic operation RegExp construction with a possible Symbol.match override has no Prepared intrinsic",
    ],
    ["Date without new", `Date.call(null, 3);`, "Date called as a function needs Date.prototype.toString"],
    [
      "another newTarget",
      `var make = function (u, a, n) { return Reflect.construct(u, a, n); }; make(Map, [], function () {});`,
      "Reflect.construct of a built-in target",
    ],
    [
      "the target itself as newTarget",
      `var make = function (u, a) { return Reflect.construct(u, a, u); }, one = function (u) { return new u(); }; one(Map); make(Map, []);`,
      "Reflect.construct of a built-in target",
    ],
    [
      "a Date of an object, as by name",
      `var make = function (u, a) { return new u(a); }; make(Date, { valueOf: function () { return 7; } });`,
      "Date construction needs string parsing or ToPrimitive",
    ],
    [
      "a call through a parameter where nothing is constructed through a value",
      `var call = function (u, a) { return u(a); }; call(Error, "m");`,
      "call through a value of a built-in the realm cannot call",
    ],
    ["a bound constructor", `var B = Map.bind(null), f = function () {}; new B();`, "new on a bound built-in function"],
    [
      "a constructor only `.constructor` reaches",
      `var m = new Map(), f = function (u) { return new u(); }; f(m.constructor);`,
      undefined,
    ],
  ])("%s", (_, body, reason) => abortsAtRunTime(body, runnerOptions(), reason), SLOW);

  it(
    "compiles a program that holds one but has no dispatcher to call it",
    async () => {
      const source = `export function run() { const t = [Map, Set]; return t.length; }`;
      expect((await compileAfterRpc(source, preparedOptions())).success).toBe(true);
    },
    SLOW,
  );
});
