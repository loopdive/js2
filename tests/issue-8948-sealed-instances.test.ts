// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8948: the instances of a sealed constructor are structs with typed fields. Each program runs with the
 * analysis, without it, and in the JS engine; the three answers are the same.
 */
import { createContext, runInContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import type * as Facts from "../src/ir/classes/sealed-facts.js";
import { compile } from "../src/test262/test262-prepared-entry.js";

const structs = vi.hoisted(() => ({ areOn: true, names: [] as string[], lies: false }));
vi.mock("../src/ir/classes/sealed-facts.js", async (original) => {
  const actual = await original<typeof Facts>();
  const sealedFacts: typeof Facts.sealedFacts = (source, known) => {
    const facts = actual.sealedFacts(source, known);
    if (!structs.areOn) return { ...facts, constructors: [] };
    structs.names = facts.constructors.map(({ layout }) => layout.name).sort();
    if (!structs.lies) return facts;
    // A wrong claim: nothing but instances of sealed constructors reaches any access of one.
    const accesses = new Map(
      [...facts.accesses].map(([node, access]) => [node, { ...access, hasOtherReceivers: false }]),
    );
    return { ...facts, accesses };
  };
  return { ...actual, sealedFacts };
});

const OPTIONS = {
  fileName: "sealed.ts",
  allowJs: true,
  skipSemanticDiagnostics: true,
  target: "standalone",
  wholeProgram: { kind: "prepared-program-required", version: 1 },
} as const;

/** The program's `test()` gives a string; the module answers it one unit at a time. */
const READER = `
var __text;
export function unit(i: number): number { if (i === 0) __text = String(test()); return i < __text.length ? __text.charCodeAt(i) : -1; }`;

async function run(source: string): Promise<{ answer: string; binary: Uint8Array }> {
  const result = await compile(source + READER, { ...OPTIONS } as never);
  expect(result.success, result.success ? "" : JSON.stringify(result.errors)).toBe(true);
  const { exports } = (await WebAssembly.instantiate(result.binary as BufferSource, {})).instance;
  const unit = exports.unit as (i: number) => number;
  let answer = "";
  for (let i = 0, code = unit(0); code >= 0; code = unit(++i)) answer += String.fromCharCode(code);
  return { answer, binary: result.binary };
}

/** The program answers as in the JS engine, with the instances of `sealed` as structs and with none. */
async function check(source: string, sealed: readonly string[]) {
  structs.names = [];
  const expected = String(runInContext(`${source}\ntest()`, createContext({})));
  structs.areOn = false;
  const generic = await run(source);
  structs.areOn = true;
  const typed = await run(source);
  expect(structs.names).toEqual(sealed);
  expect(generic.answer).toBe(expected);
  expect(typed.answer).toBe(expected);
  expect(Buffer.compare(typed.binary, generic.binary) === 0).toBe(sealed.length === 0);
}

const POINT = `
function P(x, y) { this.x = x; this.y = y; }
P.prototype.add = function (o) { return new P(this.x + o.x, this.y + o.y); };
P.prototype.who = function () { return "P"; };
`;
const TWIN = `
function Q(x, y) { this.x = x; this.y = y; }
Q.prototype.who = function () { return "Q"; };
`;
const LIST = `
function L(next, v) { this.next = next; this.v = v; this.ok = v > 2; this.s = "s" + v; this.u = undefined; }
L.prototype.len = function () { return this.next === null ? 1 : 1 + this.next.len(); };
`;
const REPORT = `
var out = [];
function t(f) { try { out.push(String(f())); } catch (e) { out.push(e instanceof TypeError ? "TypeError" : "other"); } }
function id(v) { return v; }
`;

describe("#8948 instances of sealed constructors", { timeout: 120_000 }, () => {
  it("adds points in a loop", async () => {
    await check(
      `${POINT} function test() { var a = new P(0, 1), b = new P(1, 2.5);
        for (var i = 0; i < 1000; i++) a = a.add(b); return a.x * 3 + a.y; }`,
      ["P"],
    );
  });

  it("tells twins of equal fields apart, and answers as an object where it is used as a value", async () => {
    await check(
      `${POINT}${TWIN}${REPORT} function test() { var p = new P(1, 2), q = new Q(3, 4);
        t(function () { return p.who() + q.who(); });
        t(function () { return [p instanceof P, p instanceof Q, p instanceof Object, id(p) instanceof Array]; });
        t(function () { return typeof p + (p ? 1 : 2) + !p; });
        t(function () { return [p === p, p === q, p == q, p == null, id(p) == id(p), p !== undefined]; });
        t(function () { return [p, q, p].indexOf(q); });
        t(function () { return p.nothing; });
        t(function () { return p instanceof [3][0]; });
        return out.join(" "); }`,
      ["P", "Q"],
    );
  });

  it("updates number fields", async () => {
    await check(
      `${POINT}${REPORT} function test() { var p = new P(1, 2);
        t(function () { p.x += 5; return p.x; });
        t(function () { return p.x++ + ++p.x; });
        t(function () { p.x -= 0.5; return p.x * 2; });
        t(function () { return (p.x = 9) + p.x; });
        t(function () { var n = p.x; n = "now " + n; return n; });
        t(function () { p.x = -0; return 1 / p.x; });
        t(function () { p.x = NaN; return p.x === p.x; });
        return out.join(" "); }`,
      ["P"],
    );
  });

  it("keeps references, Booleans, strings and values of any kind, and throws on null", async () => {
    await check(
      `${POINT}${LIST}${REPORT} function test() { var l = new L(new L(null, 1), "z"), p = new P(1, 2);
        t(function () { return l.len(); });
        t(function () { return l.next.next === null; });
        t(function () { return l.next.next.v === 1; });
        t(function () { return l.u === undefined; });
        t(function () { l.u = l; return l.u === l && l.u.v === "z"; });
        t(function () { return [l.ok, l.next.ok, l.s, l.next.s]; });
        t(function () { l.v = p; return l.v.x; });
        t(function () { l.next = null; return l.len(); });
        t(function () { l.next.v = 1; });
        t(function () { return id(null).who(); });
        return out.join(" "); }`,
      ["L", "P"],
    );
  });

  it("takes the generic way for other receivers at the same site", async () => {
    await check(
      `${POINT}${REPORT} function get(o) { return o.x; } function set(o, v) { o.x = v; } function name(o) { return o.who(); }
      function test() { var p = new P(1, 2), o = { x: "plain", who: function () { return "object"; } };
        t(function () { return get(p) + get(o); });
        t(function () { set(p, 7); set(o, "changed"); return get(p) + get(o); });
        t(function () { return name(p) + name(o); });
        t(function () { return get(undefined); });
        return out.join(" "); }`,
      ["P"],
    );
  });

  it("leaves an object alone that a use takes as a whole", async () => {
    await check(
      `${POINT}${REPORT} function test() { var p = new P(1, 2);
        t(function () { return Object.keys(p).length; });
        t(function () { return p[id("x")]; });
        t(function () { return JSON.stringify(p); });
        return out.join(" "); }`,
      [],
    );
  });

  it("reads a key that is a field of some receivers and a method or nothing for others", async () => {
    await check(
      `${POINT}${REPORT} function A(v) { this.v = v; } function B(n) { this.n = n; }
      B.prototype.v = "from B";
      function test() { var list = [new A(4), new B(5), new P(1, 2)];
        t(function () { return [list[0].v, list[1].v, list[2].v, list[1].n, list[2].x]; });
        t(function () { return list[7].v; });
        return out.join(" "); }`,
      ["A", "B", "P"],
    );
  });

  it("starts a field with the prototype's value, and keeps apart what null and undefined mean", async () => {
    await check(
      `${REPORT} function T() {} T.prototype.root = null; T.prototype.size = 3; T.prototype.next = undefined;
      T.prototype.grow = function () { this.root = new N(this.root, this.size); this.size++; this.next = this; };
      function N(up, key) { this.up = up; this.key = key; if (key > 3) this.late = "l"; }
      function test() { var a = new T(), b = new T(); a.grow(); a.grow();
        t(function () { return [a.root.key, a.root.up.key, a.root.up.up === null, a.size, a.next === a]; });
        t(function () { return [b.root === null, b.size, b.next === undefined]; });
        t(function () { return [a.root.late, a.root.up.late]; });
        return out.join(" "); }`,
      ["N", "T"],
    );
  });

  it("inherits through a start-up helper, and calls the parent's constructor", async () => {
    await check(
      `${REPORT} Object.defineProperty(Object.prototype, "inherits", { value: function (B) { function I() {} I.prototype = B.prototype; this.prototype = new I(); this.up = B; } });
      function A(v) { A.up; this.v = v; this.start(); } A.prototype.start = function () { this.s = 1; }; A.prototype.name = function () { return "A" + this.v; };
      function B(v) { B.up.call(this, v); this.w = v * 2; } B.inherits(A); B.prototype.start = function () { this.s = "one"; };
      function C(v) { C.up.call(this, v); } C.inherits(A); C.prototype.name = function () { return "C" + this.v; };
      function test() { var all = [new A(1), new B(2), new C(3)];
        t(function () { return all.map(function (o) { return o.name() + o.s; }); });
        t(function () { return [all[1].w, all[1] instanceof A, all[1] instanceof B, all[0] instanceof B, all[2] instanceof C]; });
        return out.join(" "); }`,
      ["A", "B", "C"],
    );
  });

  it("follows a method that changes after the first instance", async () => {
    await check(
      `${POINT}${REPORT} function test() { var p = new P(1, 2);
        t(function () { return p.who(); });
        P.prototype.who = function () { return "later"; };
        t(function () { return p.who() + new P(3, 4).who(); });
        P.prototype = { who: function () { return "other"; } };
        t(function () { return p.who() + new P(3, 4).who(); });
        return out.join(" "); }`,
      ["P"],
    );
  });

  it("reads through optional chains, element keys and assignment targets", async () => {
    await check(
      `${POINT}${REPORT} function test() { var p = new P(1, 2), none = id(null);
        t(function () { return [p?.x, none?.x, p?.who(), p.who?.(), p.nothing?.()]; });
        t(function () { [p.x, p["y"]] = [5, 6]; return p["x"] + p.y; });
        t(function () { for (p.x of [7, 8]); return p.x; });
        t(function () { p["y"] += 2; p.x &&= 3; return [p.x, p.y]; });
        return out.join(" "); }`,
      ["P"],
    );
  });

  it("keeps instances in collections, and takes no other object for one", async () => {
    await check(
      `${POINT}${REPORT} function test() { var p = new P(1, 2), q = new P(1, 2), m = new Map(), s = new Set();
        m.set(p, "p"); m.set(q, "q"); s.add(p);
        t(function () { return [m.get(p), m.get(q), s.has(p), s.has(q), m.size]; });
        t(function () { return [[p, q].slice(1)[0] === q, [p, q].reverse()[1] === p, [p].concat([]).length]; });
        t(function () { return p(); });
        t(function () { return new p(); });
        return out.join(" "); }`,
      ["P"],
    );
  });

  /** What the analysis allows and a struct cannot answer: only the constructor it reaches stays an ordinary one. */
  const N = "function N(x) { this.x = x; }";
  it.each([
    ["new.target", "function N(x) { this.x = x; this.own = new.target === N; }", "new N(1).own"],
    [
      "Symbol.hasInstance",
      `${N} Object.defineProperty(N, Symbol.hasInstance, { value: function (v) { return v.x === 2; } });`,
      "[new N(1) instanceof N, new N(2) instanceof N]",
    ],
    ["getPrototypeOf", N, "Object.getPrototypeOf(new N(1)) === N.prototype"],
    ["a conversion to a number", `${N} N.prototype.valueOf = function () { return this.x; };`, "new N(1) + 1"],
    ["a conversion to text", `${N} N.prototype.toString = function () { return "N" + this.x; };`, "String([new N(1)])"],
    ["a key", `${N} N.prototype.toString = function () { return "k"; };`, "({ k: 4 })[new N(1)]"],
    ["Object.prototype.toString", N, "Object.prototype.toString.call(new N(1))"],
    ["Array.isArray", N, "Array.isArray(new N(1))"],
    ["isPrototypeOf", N, "N.prototype.isPrototypeOf(new N(1))"],
    ["valueOf of every object", N, "new N(1).valueOf().x"],
    ["concat", N, "[0].concat(new N(1)).length"],
    ["a getter", `${N} N.prototype = { get twice() { return this.x * 2; } };`, "new N(4).twice"],
    ["an object pattern", N, "(function () { var { x } = new N(1); return x; })()"],
    ["a parameter's pattern", N, "(function ({ x }) { return x; })(new N(1))"],
    ["an inner pattern", N, "(function () { var { a: { x } } = { a: new N(1) }; return x; })()"],
    ["an assigned pattern", N, "(function () { var x; ({ x } = new N(1)); return x; })()"],
    [
      "an iteration",
      `${N} N.prototype[Symbol.iterator] = function () { return [this.x][Symbol.iterator](); };`,
      "[...new N(1)][0]",
    ],
    [
      "a failing iteration",
      N,
      "(function () { try { for (var a of new N(1)); } catch (e) { return e instanceof TypeError; } })()",
    ],
    ["a bound constructor", N, "(function () { var M = N.bind(null, 5); return new M().x; })()"],
    ["Reflect.construct", N, "Reflect.construct(N, [6]).x"],
    [
      "one of two constructors",
      `${N} function M(x) { this.x = -x; }`,
      "[N, M].map(function (F) { return new F(1).x; })",
    ],
    ["another object as its result", "function N(x) { this.x = x; if (x === 1) return { x: 9 }; }", "new N(1).x"],
    ["a primitive prototype", `${N} N.prototype = 1;`, "(new N(1) instanceof Object)"],
    ["an instance as a prototype", `${N} function M() {} M.prototype = new N(7);`, "new M().x"],
    [
      "one function for several constructors",
      "function make() { return function N(x) { this.x = x; }; } var N = make(), O = make();",
      "[new N(1).x, new O('s').x]",
    ],
  ])("makes no structs of a constructor with %s", async (what, declaration, value) => {
    await check(
      `${POINT}${declaration} function test() { var n = new N(3), p = new P(1, 2); return n.x + " " + ${value} + p.who() + p.x; }`,
      what === "an inner pattern" ? [] : what === "an instance as a prototype" ? ["M", "P"] : ["P"],
    );
  });

  it("keeps instances across a yield and an await", async () => {
    await check(
      `${POINT}
function* pair() { yield new P(1, 2); yield new P(5, 3); }
function P2(v) { this.v = v; }
P2.prototype.down = function* () { while (this.v > 0) yield this.v--; };
var later = "";
async function grow(p) { p.x += await 5; later = "late"; return p.x; }
function test() {
  var s = "", p = new P2(3), q = new P(1, 2);
  for (var each of pair()) s += each.x;
  for (var k of p.down()) s += k;
  grow(q);
  return s + p.v + q.x + later;
}`,
      ["P", "P2"],
    );
  });

  it("ends the program where a receiver is not what the analysis says", async () => {
    structs.areOn = true;
    structs.lies = true;
    const result = await compile(
      `${POINT} function get(o) { return o.x; } function test() { var o = { x: "wrong" }; return get(new P(1, 2)) + get(o); }${READER}`,
      { ...OPTIONS } as never,
    );
    structs.lies = false;
    const { exports } = (await WebAssembly.instantiate(result.binary as BufferSource, {})).instance;
    expect(() => (exports.unit as (i: number) => number)(0)).toThrow(WebAssembly.RuntimeError);
    try {
      (exports.unit as (i: number) => number)(0);
    } catch (error) {
      expect((error as Error).stack).toContain("__js_value_unsupported");
    }
  });
});
