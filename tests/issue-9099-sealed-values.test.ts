// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9099: values of sealed instances stay int32, null, undefined or a reference where the facts know them so. Each
 * program runs with direct calls, without them, and in the JS engine; the three answers are the same.
 */
import { describe, expect, it } from "vitest";
import { check, checkCalls, REPORT, run } from "./helpers/sealed-programs.js";

const LINK = `
function L(v) { this.v = v; this.next = null; this.late = undefined; }
L.prototype.set = function (n) { this.next = n; return this; };
L.prototype.sum = function () { var s = 0, l = this; while (l != null) { s += l.v; l = l.next; } return s; };
`;

describe("#9099 values of sealed instances in their own types", { timeout: 120_000 }, () => {
  it("keeps numbers that leave int32, and minus zero", async () => {
    await check(
      `function C() { this.n = 0; this.big = 2147483647; this.z = 0; this.flags = 5; this.u = 0; }
      C.prototype.step = function () { this.n++; this.big++; this.z = -this.z; this.flags = this.flags & ~1 | 8; this.u = this.flags >>> 0; };
      C.prototype.shift = function () { this.u = -1 >>> 0; this.flags = 1 << 31; };
      function test() { var c = new C(); c.step(); c.step(); var s = [c.n, c.big, 1 / c.z, c.flags, c.u];
        c.shift(); return s.concat(c.flags, c.u, c.flags - 1, c.flags * 3, c.flags / 2, typeof c.flags, "" + c.flags).join(); }`,
      ["C"],
    );
  });

  it("reads int32 fields as numbers in every operation", async () => {
    await check(
      `function B(f) { this.f = f | 0; this.g = f & 3; }
      B.prototype.mix = function () { return [this.f + this.g, this.f % 3, this.f / 0, -this.g, this.f < this.g, this.f == 7, this.f === "7", !this.g, this.f ? 1 : 2, this.f + "s"].join(); };
      B.prototype.bump = function () { this.f = (this.f + 1) | 0; return this.f; };
      function test() { return [new B(7).mix(), new B(-7).mix(), new B(0).mix(), new B(NaN).mix(), new B(2147483647).bump(), new B(4294967301).f].join(" "); }`,
      ["B"],
    );
  });

  it("throws for a null or undefined receiver wherever the access stands", async () => {
    await check(
      `${LINK}${REPORT} var log = ""; function n(v) { log += v; return v; }
      function test() { var a = new L(1), b = new L(2); a.set(b);
        t(function () { return a.next.next.v; });
        t(function () { return a.late.v; });
        t(function () { a.next.next.v = n(3); });
        t(function () { return n(0) ? 1 : b.next.v; });
        t(function () { return n(1) && b.next.v; });
        t(function () { for (var l = a, i = 0; ; i++) { log += l.v; l = l.next; } });
        t(function () { try { return b.next.v; } finally { log += "f"; } });
        t(function () { return a.next.v + a.next.v; });
        t(function () { b.next.v++; });
        t(function () { return b.next.sum(n(4)); });
        return out.join(" ") + " " + log; }`,
      ["L"],
    );
  });

  it("keeps null and undefined apart in what a reference becomes", async () => {
    await check(
      `${LINK}${REPORT} function say(v) { return v === null ? "null" : v === undefined ? "undefined" : v.v; }
      function test() { var a = new L(1), b = new L(2), kept;
        t(function () { return [say(a.next), say(a.late), typeof a.next, typeof a.late].join(); });
        a.next = undefined; a.late = null;
        t(function () { return [say(a.next), say(a.late), a.next == a.late, a.next === a.late].join(); });
        a.next = b; a.late = b; kept = a.next; a.next = null;
        t(function () { return [say(kept), say(a.next), kept === a.late, kept === b, !a.next, !a.late].join(); });
        t(function () { return [(a.next || "none") === "none", (a.late && "some") === "some", a.late ? 1 : 2].join(); });
        return out.join(" "); }`,
      ["L"],
    );
  });

  it("does not type a var that is read before its first store", async () => {
    const early = `${REPORT} var seen = [typeof N, N == undefined, N === undefined, N + 1]; function look() { return N; } seen.push(look());
      var N = 4, F = true, W; function P() { this.v = N; } P.prototype.get = function () { return this.v & N; };`;
    await check(`${early} function test() { return seen.concat(new P().get(), F, W).join(); }`, ["P"]);
    await check(
      `var A = 1, B = 6, ON = true; function P(v) { this.v = v; } P.prototype.get = function () { return (this.v & B) + A; };
      P.prototype.turn = function () { A = A + 0.5; ON = !ON; return ON; };
      function test() { var p = new P(7); return [p.get(), p.turn(), p.get(), A, ON, typeof A, typeof ON, this.B].join(); }`,
      ["P"],
    );
    await check(
      `var A = 1; function P(v) { this.v = v; } P.prototype.get = function () { return this.v + A; };
      function test() { var p = new P(1), s = p.get(); A = undefined; s += "," + p.get(); A = "x"; return s + p.get(); }`,
      ["P"],
    );
  });

  it("gives a var without an initializer the type of its stores", async () => {
    await checkCalls(
      `${LINK} L.prototype.pick = function (k) { var l; if (k > 1) l = this.next; else if (k > 0) l = this; return l; };
      L.prototype.kind = function (k) { var l; if (k) l = this; return typeof l + (l === undefined) + (l == null); };
      L.prototype.count = function () { var n; var l; for (l = this; l != null; l = l.next) { var each; if (n === undefined) n = 0; if (each) n += 10; each = l; n++; } return n; };
      L.prototype.first = function () { var x; x = this.v; { var y; y = x; } return x + y; };
      L.prototype.early = function () { var s = typeof l; l = this; var l; return s + l.v; };
      function test() { var a = new L(1), b = new L(2); a.set(b);
        return [a.pick(0) === undefined, a.pick(1) === a, a.pick(2) === b, b.pick(2) === null, a.kind(0), a.kind(1), a.count(), a.first(), a.early()].join(); }`,
      ["a.set", "a.pick", "b.pick", "a.kind", "a.count", "a.first", "a.early"],
    );
  });

  it("sees undefined wherever a store may not have run", async () => {
    await check(
      `${LINK}${REPORT} var a = new L(1);
      var ways = [
        function (k) { var x; if (k) x = a; else x = null; return x; },
        function (k) { var x; if (k) x = a; return x; },
        function (k) { var x; k && (x = a); return x; },
        function (k) { var x; k ? (x = a) : 0; return x; },
        function (k) { var x; while (k) { x = a; k = 0; } return x; },
        function (k) { var x; do { if (k) break; x = a; } while (k); return x; },
        function (k) { var x; for (; k; x = a) { k = 0; } return x; },
        function (k) { var x; for (;;) { if (k) break; x = a; break; } return x; },
        function (k) { var x; here: { if (k) break here; x = a; } return x; },
        function (k) { var x; switch (k) { case 0: x = a; break; case 1: return x; } return x; },
        function (k) { var x; try { if (k) throw 1; x = a; } catch (e) {} return x; },
        function (k) { var x; try { if (k) throw 1; x = a; } catch (e) { x = a; } finally { t(function () { return k; }); } return x; },
        function (k) { var x; function get() { return x; } var s = get(); x = a; return k ? s : x; },
        function (k) { var y; if (k) { x = a; } else { y = x; x = a; } var x; return y; },
        function (k) { var s = []; for (var i = 0; i < 2; i++) { var x; s.push(x === undefined); x = a; } return s.join() == "true,false" ? null : a; },
        function (k) { var x; for (var i = 0; i < 2; i++) { if (i) return x; x = a; } },
        function (k) { var x; if (k) return null; x = a; return x; },
        function (k) { var x, o = k ? null : a; o?.set((x = a)); return x; }
      ];
      function say(v) { return v === null ? "null" : v === undefined ? "undefined" : "L"; }
      function test() { for (var i = 0; i < ways.length; i++) out.push(say(ways[i](0)), say(ways[i](1))); return out.join(" "); }`,
      ["L"],
    );
  });

  it("starts a number or Boolean without an initializer as undefined where that is read", async () => {
    await check(
      `function P(v) { this.v = v; }
      P.prototype.a = function (k) { var n, b; if (k) { n = 1; b = true; } return n + ":" + b + ":" + (n + 1) + typeof b; };
      P.prototype.b = function (k) { var n, b; if (k) { n = this.v; b = !k; } else { n = 2; b = !!this.v; } n++; return n + ":" + b; };
      P.prototype.c = function () { var s = ""; for (var i = 0; i < 3; i++) { var n; if (i == 1) n = i; s += n; } return s; };
      function test() { var p = new P(5); return [p.a(0), p.a(1), p.b(0), p.b(1), p.c()].join(" "); }`,
      ["P"],
    );
  });

  it("reads a constant var as its number only where every read finds it", async () => {
    await check(
      `var A = 4, B = ~A, C = A | 2, Z = -0, F = 0.5, G = A * F - 1, S = 1 << 31, SELF = SELF | 1, T = "4", U = A + T;
      if (A > 3) { var D = 7; } if (A > 5) { var E = 8; }
      function f() { return LATE; } var early = f(); var LATE = 3;
      var ONCE = 1; function P(v) { this.v = v; ONCE++; } P.prototype.get = function (A) { return [A, B, C, 1 / Z, F, G, S, SELF, T, U, D, E, early, f(), ONCE].join(); };
      P.prototype.bits = function () { return [this.v & A, this.v | C, this.v ^ B, this.v < A, this.v == A, this.v % A, this.v / Z, A === 4, typeof A, "" + A, -A, !Z].join(); };
      function test() { var p = new P(6); return p.get(9) + " " + p.bits() + " " + [this.A, this["B"]].join(); }`,
      ["P"],
    );
    await check(
      `var A = 4, B = 5; function P(v) { this.v = v; } P.prototype.get = function () { return this.v + A + B; };
      function test() { var p = new P(6), s = p.get(); this.A = 10; s += "," + p.get(); B++; return s + "," + p.get(); }`,
      ["P"],
    );
  });

  it("answers the same without structs", async () => {
    const source = `${LINK} function test() { var a = new L(1), b = new L(2.5); a.set(b); a.next = null; return a.sum() + b.sum(); }`;
    expect((await run(source, "none")).answer).toBe((await run(source)).answer);
  });

  it.each([
    ["stored in again", "let h = 10; h = 12;", ""],
    ["counted in the constructor", "let h = 10;", "h++;"],
    ["added to in a method", "let h = 10;", "this.add();"],
    ["stored in as a var", "var h = 10; h = 12;", ""],
    ["never stored in again", "let h = 10; const g = 3;", "this.v += g;"],
  ])("(#9470) reads a name of the top that is %s", async (_, names, step) => {
    await check(
      `${names}
      function P(v) { this.v = v; ${step} }
      P.prototype.add = function () { h += this.v; };
      P.prototype.read = function () { return h + this.v; };
      function test() { var a = new P(1), b = new P(2); return [a.read(), b.read(), h].join(); }`,
      ["P"],
    );
  });

  it("(#9470) throws where a method reads a `let` before its initializer", async () => {
    await check(
      `function P(v) { this.v = v; }
      P.prototype.read = function () { return late + this.v; };
      var early; try { early = new P(1).read(); } catch (e) { early = e.name; }
      let late = 4;
      function test() { return early + new P(1).read(); }`,
      ["P"],
    );
  });
});
