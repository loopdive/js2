// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9151: what instances of several constructors have in common, and constants kept as properties, answer as in the JS engine. */
import { describe, expect, it } from "vitest";
import { check, engineAnswerOf, run } from "./helpers/sealed-programs.js";

const INHERITS = `
Object.defineProperty(Object.prototype, "extend", { value: function (above) { function T() {} T.prototype = above.prototype; this.prototype = new T(); this.above = above; } });
function show(x) { return x === undefined ? "undefined" : x === null ? "null" : x.name(); }
function thrown(f) { try { return f(); } catch (e) { return e instanceof TypeError ? "TypeError" : "other"; } }
`;

/** A base with two levels below it, whose fields have the same names in another order and one with another type. */
const TREE = `${INHERITS}
function Base(rank) { this.rank = rank; this.next = null; }
Base.prototype.name = function () { return "Base" + this.rank; };
Base.prototype.link = function (to) { this.next = to; return this.next === to; };
Base.prototype.last = function () { var at = this; while (at.next != null) at = at.next; return at; };
function Two(a, b, rank) { this.a = a; this.b = b; Two.above.call(this, rank); }
Two.extend(Base);
Two.prototype.name = function () { return "Two" + this.rank + this.sum(); };
Two.prototype.sum = function () { return this.a + this.b; };
function Scaled(a, b, scale) { this.scale = scale; this.label = "s"; Scaled.above.call(this, a, b, 2); }
Scaled.extend(Two);
Scaled.prototype.sum = function () { return (this.a + this.b) * this.scale; };
function Leaf(rank) { Leaf.above.call(this, rank); this.label = 5; }
Leaf.extend(Base);
Leaf.prototype.name = function () { return "Leaf" + this.rank + this.label; };
`;

const same = async (source: string): Promise<void> => {
  const { answer, sealed } = await run(source);
  expect(answer).toBe(engineAnswerOf(source));
  expect(sealed.length).toBeGreaterThan(1);
};

describe("#9151 slots that several constructors share", { timeout: 240_000 }, () => {
  it("reads and writes what all of them have", () =>
    same(`${TREE} function test() {
      var all = [new Two(1, 2, 3), new Scaled(3, 4, 5), new Leaf(6), new Base(7)], log = [];
      for (var i = 0; i < all.length; i++) { var x = all[i]; x.rank += 0.5; log.push(x.rank, x.name(), x.next === null, x.link(all[(i + 1) % 4]), x.next.rank, x.label); }
      all[3].next = undefined; log.push(show(all[0].last()), all[3].next === undefined, all[3].next === null, all[3].next == null);
      all[3].next = null; log.push(show(all[0].last()), all[3].next === null);
      return log.join(); }`));

  it("tells the constructors apart", () =>
    same(`${TREE} function test() { var log = [], all = [new Two(1, 2, 3), new Scaled(3, 4, 5), new Leaf(6), new Base(7), null, undefined];
      for (var i = 0; i < all.length; i++) { var x = all[i];
        log.push(x instanceof Base, x instanceof Two, x instanceof Scaled, x instanceof Leaf, thrown(function () { return x.rank; }), thrown(function () { return x.name(); }), thrown(function () { return typeof x.sum; }), thrown(function () { return x.a; })); }
      return log.join(); }`));

  it("does not take one constructor for another whose struct has the same types", () =>
    same(`${INHERITS} function A(x) { this.x = x; this.p = x; } function B(x) { this.x = x; this.q = x; } function C(x) { this.x = x; this.r = x; } function D(x) { this.x = x; this.p = x; }
      A.prototype.name = function () { return "A"; }; B.prototype.name = function () { return "B"; }; C.prototype.name = function () { return "C"; }; D.prototype.name = function () { return "D"; };
      function test() { var all = [new A(1), new B(2), new C(3), new D(4)], log = [];
        for (var i = 0; i < 4; i++) { var o = all[i]; log.push(o.name(), o.x, o.p, o.q, o.r, o instanceof A, o instanceof D); } return log.join(); }`));

  it("keeps undefined apart from an instance where a field can be null too", () =>
    same(`${TREE} function Slot() { this.at = null; } Slot.prototype.put = function (x) { this.at = x; return this; }; Slot.prototype.kind = function () { var x = this.at; return x === undefined ? "u" : x === null ? "n" : x.name() + x.rank; };
      function Only() { this.two = null; } Only.prototype.put = function (x) { this.two = x; return this; };
      function test() { var s = new Slot(), o = new Only(), log = [s.kind()], all = [new Two(1, 2, 3), undefined, new Leaf(6), null, new Scaled(1, 1, 1)];
        for (var i = 0; i < all.length; i++) log.push(s.put(all[i]).kind(), s.at instanceof Base, s.at == null);
        o.put(new Scaled(1, 2, 3)); s.put(o.two); log.push(s.kind()); o.put(undefined); s.put(o.two); log.push(s.kind(), s.at === undefined, s.at instanceof Two); o.put(null); s.put(o.two); log.push(s.kind());
        return log.join(); }`));

  it("compiles where classes of equal fields share a string or an array", () =>
    same(`function A(n) { this.y = [n]; this.s = "a" + n; } function B(n) { this.y = [n, n]; this.s = "b"; }
      function test() { var all = [new A(0), new B(1), new B(2)], log = [];
        for (var i = 0; i < 3; i++) { var x = all[i]; log.push(x.s, x.y.length, x.y.push(4), x instanceof A, x instanceof B); } return log.join(); }`));

  it("joins an integer and a fraction in one slot", () =>
    same(`function I(n) { this.n = n; this.i = 0; } function F(n) { this.n = n; this.f = 0; } I.prototype.get = F.prototype.get = function () { return this.n; };
      function test() { var all = [new I(3), new F(0.5), new I(-0), new F(4)], log = []; for (var i = 0; i < 4; i++) { log.push(all[i].n, 1 / all[i].get()); all[i].n++; log.push(all[i].n | 0, all[i].get()); } return log.join(); }`));
});

describe("#9151 constants kept as properties", { timeout: 240_000 }, () => {
  it("reads them wherever only one store gives them", () =>
    check(
      `var D = new Object(); D.A = 1; D.B = -2; D.C = D.A + 4; var E = {}; E.A = 1; E.A = 2; E.X = E.Y = 5; if (E.A) E.Z = 9;
      var F = {}; function late() { return typeof F.Q; } var early = late(); F.Q = 3; F.S = 1; Object.freeze(F); F.T = 2;
      var G = {}; G.A = 1; G["B"] = 2; function setG(k, v) { G[k] = v; } var H = {}; H.A = 1; function setH(v) { H.A = v; }
      var J = {}; J.A = 3; delete J.A; var M = Object.create({ A: 8 }); M.A = 5; var N = {}; N.A = 1; function drop() { delete N.A; }
      var S = {}; Object.defineProperty(S, "A", { get: function () { return 7; }, set: function () {} }); S.A = 1;
      function K() { this.d = D.A; this.e = E.A; }
      function test() { var k = new K(), r = [D.A, D.B, D.C, E.A, E.X, E.Y, E.Z, early, late(), F.Q, F.T, G.A, H.A, J.A, M.A, N.A, S.A, k.d, k.e, D.A === 1, -D.B];
        setG("A", 5); setH(6); drop(); r.push(G.A, G.B, H.A, N.A); return r.join(); }`,
      ["K"],
    ));

  it("not where a read-only property keeps the store from it", () =>
    check(
      `function D() {} D.length = 5; D.A = 1; var E = Object.create(Object.freeze({ A: 2 })); E.A = 1; E.B = 3;
      function K() { this.d = D.length; this.e = E.A; }
      function test() { var k = new K(); return [D.length, D.A, E.A, E.B, k.d, k.e].join(); }`,
      ["K"],
    ));

  it("not where the object can be another one", () =>
    check(
      `var D = {}; D.A = 1; function K() { this.d = D.A; } function swap() { D = { A: 9 }; }
      function test() { var r = [D.A, new K().d]; swap(); r.push(D.A, new K().d); return r.join(); }`,
      ["K"],
    ));
});

describe("#9151 equality of references", { timeout: 240_000 }, () => {
  it("compares instances, null and undefined", () =>
    same(`
function A(n) { this.n = n; this.r = null; this.b = null; } function B(n) { this.k = 1; this.n = n; this.r = null; this.b = null; }
function U() { this.u = undefined; if (this.u === 1) this.u = new A(0); }
A.prototype.set = B.prototype.set = function (x) { this.r = x; return this; };
A.prototype.only = B.prototype.only = function (x) { this.b = x; return this; };
function t(x, y) { return [x.r == y.r, x.r != y.r, x.r === y.r, x.r !== y.r, x.b == y.b, x.b === y.b, x.r == x.r, x.r === x.r, x.b == x.r, x.b === y.r, x == y, x === y, x.r == null, x.r === undefined].map(Number).join(""); }
function test() { var a = new A(1), b = new B(1), vs = [null, undefined, a, b, new A(1)], bs = [null, a, new A(1)], out = [];
  for (var i = 0; i < 5; i++) for (var j = 0; j < 5; j++) for (var k = 0; k < 3; k++) { var x = new A(2), y = new B(3); x.set(vs[i]).only(bs[k]); y.set(vs[j]).only(bs[(k + i) % 3]); out.push(t(x, y)); if (x.r == y.r) out.push("e"); if (!(x.r != y.r)) out.push("f"); }
  var u = new U(); out.push(u.u == a.r, u.u === a.r, a.set(undefined).r === u.u); return out.join(); }
`));
});
