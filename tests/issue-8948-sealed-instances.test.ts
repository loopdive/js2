// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #8948: the instances of a sealed constructor are structs with typed fields. */
import { describe, expect, it } from "vitest";
import { whileLayoutsArePossible } from "../src/ir/analysis/object-flow/sealed-layouts.js";
import { binaryOf, check, POINT, REPORT, run } from "./helpers/sealed-programs.js";

const TWIN = `
function Q(x, y) { this.x = x; this.y = y; }
Q.prototype.who = function () { return "Q"; };
`;
const LIST = `
function L(next, v) { this.next = next; this.v = v; this.ok = v > 2; this.s = "s" + v; this.u = undefined; }
L.prototype.len = function () { return this.next === null ? 1 : 1 + this.next.len(); };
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

  // (#10222) The promise that this step answers has no `value` of a generator.
  it("follows the step that a generator took from another iterator", async () => {
    await check(
      `function P(x, y) { this.x = x; this.y = y; }
P.prototype.sum = function () { return this.x + this.y; };
function Q(z) { this.z = z; }
Q.prototype.sum = function () { return "Q" + this.z; };
Object.defineProperty(Promise.prototype, "value", {
  get: function () { this.catch(function () {}); return new Q("q"); },
});
function* one() { yield new P(1, 2); }
async function* later() { yield 1; }
function test() {
  var a = one(), s = "";
  a.next = later().next;
  for (var x of a) { s += x.sum() + x.x + x.z; break; }
  return s;
}`,
      [],
    );
  });

  it("makes a struct where `new` finds the constructor through an object", async () => {
    await check(
      `${POINT} P.prototype.next = function () { return new this.constructor(this.x + 1, 0); };
      function test() { var p = new P(1, 2), held = { constructor: P }, q = new p.constructor(5, 6), r = new held.constructor(7, 8);
        return p.next().next().x + q.who() + r.who() + (r instanceof P); }`,
      ["P"],
    );
  });

  it("adds the answer of instanceof to a value of any kind", async () => {
    await check(
      `${POINT} function test() { var p = new P(1, 2), is = p instanceof P, isOther = [] instanceof P; p.x = "s"; return is + p.x + isOther; }`,
      ["P"],
    );
  });

  it("comes to an end where the constructor calls a method that a child overrides", async () => {
    await check(
      `function A() {} A.prototype.start = function () { this.s = 1; };
      function B() { this.start(); this.a = 1; } B.prototype = Object.create(A.prototype);
      B.prototype.start = function () { this.c = 2; };
      function test() { var b = new B(); return b.a + b.c + " " + b.s; }`,
      ["B"],
    );
  });

  it("does not mind a comment that spells import, and refuses a program that imports itself", async () => {
    await check(`// import\n${POINT} function test() { return new P(1, 2).x; }`, ["P"]);
    const self = `import * as own from "./sealed.ts"; export function K(v) { this.v = v; }
      function test() { return new own.K("s").v + new K(1).v; }`;
    expect(await run(self)).toEqual({ answer: "s1", sealed: [] });
  });

  it("knows what a store through the global object puts into a var of a script with an export", async () => {
    const stores = {
      "by name": `globalThis.g = "q";`,
      "by the this of a function": `(function () { this.g = "q"; })();`,
      "by an arrow's this": `arrow();`,
      "by a computed key": `globalThis[key] = "q";`,
      "in a helper": `store(globalThis, "q");`,
      "with defineProperty": `Object.defineProperty(globalThis, "g", { value: "q" });`,
      "in an instance": `globalThis.held.x = "q"; g = held.x;`,
    };
    for (const [how, code] of Object.entries(stores)) {
      const { answer } = await run(`function P(x) { this.x = x; }
        var g = 1, key = "g", held = new P(1), arrow = () => { this.g = "q"; };
        function store(object, value) { object.g = value; }
        function test() { ${code} return g + new P(g).x; }`);
      expect(answer, how).toBe("qq");
    }
  });

  it("knows that the host can store in an exported variable", async () => {
    const reader = `function P(x) { this.x = x; } export function read(): number { return J + new P(J).x / 2; }`;
    for (const code of ["export var J = 4;", "export let J = 4;", "var K = 4; export { K as J };"]) {
      const source = `${code} ${code.includes("K") ? reader.replaceAll("J", "K") : reader} function test() {}`;
      const binary = (await binaryOf(source, "real")) as BufferSource;
      const { J, read } = (await WebAssembly.instantiate(binary, {})).instance.exports as {
        J: WebAssembly.Global;
        read(): number;
      };
      expect(read()).toBe(6);
      J.value = 2 ** 40 + 0.5;
      expect(read()).toBe((2 ** 40 + 0.5) * 1.5);
    }
  });

  it("gives up after a number of rounds that no program needs", () => {
    const isPossible = whileLayoutsArePossible();
    const flow = { growth: { values: 0 } } as Parameters<typeof isPossible>[0];
    const rounds = Array.from({ length: 1000 }, () => isPossible(flow, true));
    expect(rounds.indexOf(false)).toBe(200);
    expect(rounds.lastIndexOf(true)).toBe(199);
  });

  it("answers the same with no struct", async () => {
    const { answer } = await run(
      `${POINT}${LIST} function test() { return new L(new P(1, 2), 3).next.who(); }`,
      "none",
    );
    expect(answer).toBe("P");
  });

  it("ends the program where a receiver is not what the analysis says", async () => {
    const program = `${POINT} function get(o) { return o.x; } function test() { var o = { ["x"]: "wrong" }; return get(new P(1, 2)) + get(o); }`;
    const failure = await run(program, "wrong").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(WebAssembly.RuntimeError);
    expect((failure as Error).stack).toContain("__js_value_unsupported");
  });
});
