// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 Stage 4 — a built-in method call on a DYNAMIC receiver
// (`x.toString()`, `list.join("-")`, `x.push(v)`, `f.call(t, a, b)`) lowers
// through the per-(method, arity) wrapper `__ir_dyn_mcall_<m>_<n>` on the
// host-free lanes. The wrapper reads the property once; a callable result (an
// own or inherited user method) is invoked with the receiver as `this`, an
// undefined one runs legacy's any-receiver brand dispatch (number, boolean,
// string, symbol, vec), anything else throws TypeError. Known limit: the
// brand arm re-reads the property, so an accessor whose getter answers
// undefined runs twice. Before it, #7110/#7117 kept these calls
// legacy, because the generic `__extern_method_call` answers `undefined` for
// primitive and vec receivers off the host lane.
//
// Every program is also run under node and must agree, and every subject must
// be an IR body that calls the wrapper.
import { describe, expect, it } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

function node(source: string): number {
  return new Function(`"use strict";\n${source.replace(/\bexport /g, "")}\nreturn run();`)() as number;
}

/** Each check is a boolean expression; `run()` sets bit i when check i holds. */
function program(prelude: string, checks: readonly string[], body = ""): string {
  return `${prelude}
export function run() {
  var n = 0;
  var list = [1, 2];
${body}${checks.map((check, i) => `  if (${check}) n += ${2 ** i};`).join("\n")}
  return n;
}`;
}

function wrong(checks: readonly string[], got: number, expected: number): string[] {
  return checks.filter((_, i) => (expected & (2 ** i)) !== 0 && (got & (2 ** i)) === 0);
}

const SUBJECTS = `function str0(x) { return x.toString(); }
function join1(x) { return x.join("-"); }
function push1(x) { return x.push(9); }
function slice2(x) { return x.slice(1, 3); }
function call3(f, t) { return f.call(t, 2, 3); }
function Box(v) { this.v = v; }
Box.prototype.toString = function () { return "Box(" + this.v + ")"; };
Box.prototype.join = function (s) { return "J" + s + this.v; };
Box.prototype.push = function (v) { this.v = this.v + v; return this.v; };
Box.prototype.slice = function (a, b) { return this.v * 100 + a * 10 + b; };
function Plain(v) { this.v = v; }
function gTop(a, b) { return this.k + a * b; }
gTop.extra = 1;
function hTop(a, b) { return a + b; }`;

const CHECKS = [
  // toString across brands
  `str0(5) === "5"`,
  `str0(2.5) === "2.5"`,
  `str0(true) === "true"`,
  `str0("ab") === "ab"`,
  `str0(Symbol("s")) === "Symbol(s)"`,
  `str0([1, 2]) === "1,2"`,
  `str0({ a: 1 }) === "[object Object]"`,
  `str0({ toString: function () { return "own"; } }) === "own"`,
  `str0(new Box(3)) === "Box(3)"`,
  `str0(new Plain(3)) === "[object Object]"`,
  // join: vec (legacy's generic algorithm), own method, constructor prototype
  `join1([1, 2, 3]) === "1-2-3"`,
  `join1({ join: function (s) { return s + s; } }) === "--"`,
  `join1(new Box(4)) === "J-4"`,
  // push: vec (mutates the caller's vec), own method, constructor prototype
  `push1(list) === 3 && list.length === 3 && list[2] === 9`,
  `push1({ v: 1, push: function (v) { return this.v + v; } }) === 10`,
  `push1(new Box(1)) === 10`,
  // a two-argument built-in: string, vec, constructor prototype
  `slice2("hello") === "el"`,
  `String(slice2([1, 2, 3, 4])) === "2,3"`,
  `slice2(new Box(4)) === 413`,
  // Function.prototype.call on a closure receiver, three arguments
  `call3(function (a, b) { return this.k + a * b; }, { k: 1 }) === 7`,
  `call3(function (a, b) { return this.v + a + b; }, new Box(2)) === 7`,
  // … and on function-object receivers: a declaration with an expando, a bare one
  `call3(gTop, { k: 2 }) === 8`,
  `call3(hTop, null) === 5`,
] as const;

const SOURCE = program(SUBJECTS, CHECKS);

describe("#7106 Stage 4 — the dynamic method-call brand-dispatch wrapper", () => {
  it("node agrees with every expectation (the fixture is honest)", () => {
    expect(wrong(CHECKS, node(SOURCE), 2 ** CHECKS.length - 1)).toEqual([]);
  });
});

describe("#7106 Stage 4 — the dynamic method-call brand-dispatch wrapper", () => {
  itAnswersAsNode([
    [
      "top-level IR bodies call the wrapper and match node on the standalone lane",
      `function str0(x) { return x.toString(); }
function join1(x) { return x.join("-"); }
function push1(x) { return x.push(9); }
function slice2(x) { return x.slice(1, 3); }
function call3(f, t) { return f.call(t, 2, 3); }
function Box(v) { this.v = v; }
Box.prototype.toString = function () { return "Box(" + this.v + ")"; };
Box.prototype.join = function (s) { return "J" + s + this.v; };
Box.prototype.push = function (v) { this.v = this.v + v; return this.v; };
Box.prototype.slice = function (a, b) { return this.v * 100 + a * 10 + b; };
function Plain(v) { this.v = v; }
function gTop(a, b) { return this.k + a * b; }
gTop.extra = 1;
function hTop(a, b) { return a + b; }
export function run() {
  var n = 0;
  var list = [1, 2];
  if (str0(5) === "5") n += 1;
  if (str0(2.5) === "2.5") n += 2;
  if (str0(true) === "true") n += 4;
  if (str0("ab") === "ab") n += 8;
  if (str0(Symbol("s")) === "Symbol(s)") n += 16;
  if (str0([1, 2]) === "1,2") n += 32;
  if (str0({ a: 1 }) === "[object Object]") n += 64;
  if (str0({ toString: function () { return "own"; } }) === "own") n += 128;
  if (str0(new Box(3)) === "Box(3)") n += 256;
  if (str0(new Plain(3)) === "[object Object]") n += 512;
  if (join1([1, 2, 3]) === "1-2-3") n += 1024;
  if (join1({ join: function (s) { return s + s; } }) === "--") n += 2048;
  if (join1(new Box(4)) === "J-4") n += 4096;
  if (push1(list) === 3 && list.length === 3 && list[2] === 9) n += 8192;
  if (push1({ v: 1, push: function (v) { return this.v + v; } }) === 10) n += 16384;
  if (push1(new Box(1)) === 10) n += 32768;
  if (slice2("hello") === "el") n += 65536;
  if (String(slice2([1, 2, 3, 4])) === "2,3") n += 131072;
  if (slice2(new Box(4)) === 413) n += 262144;
  if (call3(function (a, b) { return this.k + a * b; }, { k: 1 }) === 7) n += 524288;
  if (call3(function (a, b) { return this.v + a + b; }, new Box(2)) === 7) n += 1048576;
  if (call3(gTop, { k: 2 }) === 8) n += 2097152;
  if (call3(hTop, null) === 5) n += 4194304;
  return n;
}`,
      { run: [] },
    ],
    [
      "lowers a planned member closure's dynamic method calls in <module-init>",
      `/** @returns {number} */ function subject() { return 0; }
subject.str = function (x, expected) { if (x.toString() !== expected) throw "str"; };
subject.join = function (x, s, expected) { if (x.join(s) !== expected) throw "join"; };
subject.push = function (x, v, expected) { if (x.push(v) !== expected) throw "push"; };
subject.invoke = function (f, t, a, b, expected) { if (f.call(t, a, b) !== expected) throw "call"; };
subject.slice = function (x, a, b, expected) { if (x.slice(a, b).toString() !== expected) throw "slice"; };
export function run() {
  var n = 0;
  var list = [1, 2];
  try { subject.str(5, "5"); n += 1; } catch (e) { n += 0; }
  try { subject.str(true, "true"); n += 2; } catch (e) { n += 0; }
  try { subject.str("ab", "ab"); n += 4; } catch (e) { n += 0; }
  try { subject.str(Symbol("s"), "Symbol(s)"); n += 8; } catch (e) { n += 0; }
  try { subject.str([1, 2], "1,2"); n += 16; } catch (e) { n += 0; }
  try { subject.str({ a: 1 }, "[object Object]"); n += 32; } catch (e) { n += 0; }
  try { subject.str({ toString: function () { return "own"; } }, "own"); n += 64; } catch (e) { n += 0; }
  try { subject.join([1, 2, 3], "-", "1-2-3"); n += 128; } catch (e) { n += 0; }
  try { subject.join({ v: 4, join: function (s) { return "J" + s + this.v; } }, "+", "J+4"); n += 256; } catch (e) { n += 0; }
  try { subject.push(list, 9, 3); n += 512; } catch (e) { n += 0; }
  try { subject.str(list, "1,2,9"); n += 1024; } catch (e) { n += 0; }
  try { subject.push({ v: 1, push: function (v) { this.v = this.v + v; return this.v; } }, 5, 6); n += 2048; } catch (e) { n += 0; }
  try { subject.invoke(function (a, b) { return this.k + a * b; }, { k: 1 }, 2, 3, 7); n += 4096; } catch (e) { n += 0; }
  try { subject.slice("hello", 1, 3, "el"); n += 8192; } catch (e) { n += 0; }
  try { subject.slice([1, 2, 3, 4], 1, 3, "2,3"); n += 16384; } catch (e) { n += 0; }
  return n;
}`,
      { run: [] },
    ],
    [
      "admits a wrapped carrier call in a closure that mints a carrier join (#7113's new shape)",
      `/** @returns {number} */ function subject() { return 0; }
subject.msg = function (message, expected) {
  message = message === undefined ? "" : message;
  if (message.toString() !== expected) throw "msg";
};
subject.label = function (message) {
  message = message === undefined ? "" : message;
  return message.label();
};
export function run() {
  var n = 0;
  var list = [1, 2];
  var nullReceiver = 0;
  try { subject.msg(null, ""); } catch (e) { nullReceiver = e instanceof TypeError ? 1 : 2; }
  if ((function () { try { subject.msg(undefined, ""); return true; } catch (e) { return false; } })()) n += 1;
  if ((function () { try { subject.msg(5, "5"); return true; } catch (e) { return false; } })()) n += 2;
  if ((function () { try { subject.msg(Symbol("s"), "Symbol(s)"); return true; } catch (e) { return false; } })()) n += 4;
  if ((function () { try { subject.msg([1, 2], "1,2"); return true; } catch (e) { return false; } })()) n += 8;
  if (nullReceiver === 1) n += 16;
  return n;
}`,
      {},
    ],
    [
      "admits a wrapped carrier call in a closure that mints a carrier join (#7113's new shape) (2)",
      `/** @returns {number} */ function subject() { return 0; }
subject.msg = function (message, expected) {
  message = message === undefined ? "" : message;
  if (message.toString() !== expected) throw "msg";
};

export function run() {
  var n = 0;
  var list = [1, 2];
  var nullReceiver = 0;
  try { subject.msg(null, ""); } catch (e) { nullReceiver = e instanceof TypeError ? 1 : 2; }
  if ((function () { try { subject.msg(undefined, ""); return true; } catch (e) { return false; } })()) n += 1;
  if ((function () { try { subject.msg(5, "5"); return true; } catch (e) { return false; } })()) n += 2;
  if ((function () { try { subject.msg(Symbol("s"), "Symbol(s)"); return true; } catch (e) { return false; } })()) n += 4;
  if ((function () { try { subject.msg([1, 2], "1,2"); return true; } catch (e) { return false; } })()) n += 8;
  if (nullReceiver === 1) n += 16;
  return n;
}`,
      { run: [] },
    ],
    [
      "takes the brand branch first for a primitive wrapper object; IR = legacy = node (#6610)",
      {
        "/__main.js": `function f(x, p) { return x.toPrecision(p); }
export function c0() { try { return (f(new Number(1234.5678), 3) === "1.23e+3") ? 1 : 0; } catch (e) { return -1; } }
export function c1() { try { return (f(1234.5678, 3) === "1.23e+3") ? 1 : 0; } catch (e) { return -1; } }`,
      },
      { c0: [], c1: [] },
    ],
    [
      "takes the brand branch first for a primitive wrapper object; IR = legacy = node (#6610) (2)",
      {
        "/__main.js": `function f(x, p) { return x.toFixed(p); }
export function c0() { try { return (f(new Number(2.5), 1) === "2.5") ? 1 : 0; } catch (e) { return -1; } }
export function c1() { try { return (f(2.5, 1) === "2.5") ? 1 : 0; } catch (e) { return -1; } }`,
      },
      { c0: [], c1: [] },
    ],
    [
      "takes the brand branch first for a primitive wrapper object; IR = legacy = node (#6610) (3)",
      {
        "/__main.js": `function f(x) { return x.toString(); }
var sym = Symbol("s");
export function c0() { try { return (f(new Number(5)) === "5") ? 1 : 0; } catch (e) { return -1; } }
export function c1() { try { return (f(new String("q")) === "q") ? 1 : 0; } catch (e) { return -1; } }
export function c2() { try { return (f(new Boolean(true)) === "true") ? 1 : 0; } catch (e) { return -1; } }
export function c3() { try { return (f(Object(sym)) === "Symbol(s)") ? 1 : 0; } catch (e) { return -1; } }`,
      },
      { c0: [], c1: [], c2: [], c3: [] },
    ],
    [
      "takes the brand branch first for a primitive wrapper object; IR = legacy = node (#6610) (4)",
      {
        "/__main.js": `function f(x) { return x.valueOf(); }
var sym = Symbol("s");
export function c0() { try { return (f(new Number(5)) === 5) ? 1 : 0; } catch (e) { return -1; } }
export function c1() { try { return (f(new String("q")) === "q") ? 1 : 0; } catch (e) { return -1; } }
export function c2() { try { return (f(new Boolean(false)) === false) ? 1 : 0; } catch (e) { return -1; } }
export function c3() { try { return (f(Object(sym)) === sym) ? 1 : 0; } catch (e) { return -1; } }`,
      },
      { c0: [], c1: [], c2: [], c3: [] },
    ],
    [
      "takes the brand branch first for a primitive wrapper object; IR = legacy = node (#6610) (5)",
      {
        "/__main.js": `function f(x) { return x.toString(); }
var own = new Number(5);
own.toString = function () { return "own"; };
export function c0() { try { return (f(own) === "own") ? 1 : 0; } catch (e) { return -1; } }
export function c1() { try { return (f(new Number(6)) === "6") ? 1 : 0; } catch (e) { return -1; } }`,
      },
      { c0: [], c1: [] },
    ],
    [
      "refuses before claiming when legacy types the receiver parameter past the carrier (#6970 review)",
      `function ask(x) { return x.join(); }
export function run() { return ask([1, 2]) === "1,2" ? 1 : 0; }`,
      { run: [] },
    ],
    [
      "refuses before claiming when legacy types the receiver parameter past the carrier (#6970 review) (2)",
      `function ask(x, a) { return x.join(a); }
export function run() { try { return ask("abc", "-") === "abc" ? 1 : 0; } catch (e) { return -1; } }`,
      { run: [] },
    ],
    [
      "refuses before claiming when legacy types the receiver parameter past the carrier (#6970 review) (3)",
      `function ask(x, a) { return x.push(a); }
export function run() { try { return ask("abc", 1) === 4 ? 1 : 0; } catch (e) { return -1; } }`,
      { run: [] },
    ],
    [
      "refuses before claiming when legacy types the receiver parameter past the carrier (#6970 review) (4)",
      `function ask(x, a, b) { return x.slice(a, b).length; }
export function run() { return ask([1, 2, 3, 4], 1, 3); }`,
      { run: [] },
    ],
    [
      "refuses before claiming when legacy types the receiver parameter past the carrier (#6970 review) (5)",
      `function ask(x) { return x.join(); }
export function run() { return ask([1, 2]) === "1,2" && ask({ join: function () { return "j"; } }) === "j" ? 1 : 0; }`,
      { run: [] },
    ],
    [
      "throws TypeError for a non-callable or nullish receiver property and reads a getter once",
      `function str0(x) { return x.toString(); }
function join1(x) { return x.join("-"); }
function push1(x) { return x.push(9); }
function slice2(x) { return x.slice(1, 3); }
function call3(f, t) { return f.call(t, 2, 3); }
function Box(v) { this.v = v; }
Box.prototype.toString = function () { return "Box(" + this.v + ")"; };
Box.prototype.join = function (s) { return "J" + s + this.v; };
Box.prototype.push = function (v) { this.v = this.v + v; return this.v; };
Box.prototype.slice = function (a, b) { return this.v * 100 + a * 10 + b; };
function Plain(v) { this.v = v; }
function gTop(a, b) { return this.k + a * b; }
gTop.extra = 1;
function hTop(a, b) { return a + b; }
export function run() {
  var n = 0;
  var list = [1, 2];
  var nonCallable = 0;
  try { join1({ join: 1 }); } catch (e) { nonCallable = e instanceof TypeError ? 1 : 2; }
  var nullReceiver = 0;
  try { join1(null); } catch (e) { nullReceiver = e instanceof TypeError ? 1 : 2; }
  var ownUndefined = 0;
  try { str0({ toString: undefined }); } catch (e) { ownUndefined = e instanceof TypeError ? 1 : 2; }
  var reads = 0;
  var viaGetter = { v: 7 };
  Object.defineProperty(viaGetter, "push", {
    get: function () { reads++; return function (x) { return this.v + x; }; },
  });
  if (nonCallable === 1) n += 1;
  if (nullReceiver === 1) n += 2;
  if (ownUndefined === 1) n += 4;
  if (push1(viaGetter) === 16 && reads === 1) n += 8;
  if (join1([1, 2]) === "1-2") n += 16;
  if (str0(5) === "5") n += 32;
  if (push1(list) === 3) n += 64;
  return n;
}`,
      { run: [] },
    ],
    [
      "refuses a spread call and an arity above the wrapper range at select; a `$` name is wrapped",
      `function spread(o, a) { return o.slice(...a); }
function wide(o) { return o.slice(0, 1, 2, 3); }
function dollar(o) { return o.$m(1, 2); }
export function run() {
  var n = 0;
  var list = [1, 2];
  if (dollar({ $m: function (a, b) { return a + b; } }) === 3) n += 1;
  return n;
}`,
      { run: [] },
    ],
    [
      "keeps a user method name with at most one argument on the generic open-$Object call",
      `function label(o) { return o.label(); }
export function run() {
  var n = 0;
  var list = [1, 2];
  if (label({ label: function () { return "a"; } }) === "a") n += 1;
  if (label({ x: 1, label: function () { return "b"; } }) === "b") n += 2;
  return n;
}`,
      { run: [] },
    ],
    [
      "routes a wider user method call through the wrapper",
      `function add(o) { return o.add(2, 3); }
function Acc(v) { this.v = v; }
Acc.prototype.add = function (a, b) { return this.v + a + b; };
export function run() {
  var n = 0;
  var list = [1, 2];
  if (add({ add: function (a, b) { return a * b; } }) === 6) n += 1;
  if (add(new Acc(10)) === 15) n += 2;
  return n;
}`,
      { run: [] },
    ],
  ]);
});
