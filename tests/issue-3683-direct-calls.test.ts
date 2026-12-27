// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
var P = function P(n) { this.pos = n; };
var pp = P.prototype;
pp.bump = function (k) { this.pos = this.pos + k; return this.pos; };
pp.twice = function (k) { return this.bump(k) + this.bump(k); };
export function test(): number { var p = new P(0); return p.twice(3); }
`,
  `
var P = function P() {};
var pp = P.prototype;
pp.same = function (value) { return value === this ? 1 : 0; };
pp.go = function () { return this.same(this); };
export function test(): number { return new P().go(); }
`,
  `
var P = function P() { this.log = 0; };
var pp = P.prototype;
pp.note = function (d) { this.log = this.log * 10 + d; return this.log; };
pp.order = function () { this.note(1); this.note(2); return this.note(3); };
export function test(): number { var p = new P(); return p.order(); }
`,
  `
var P = function P() { this.log = 0; };
var pp = P.prototype;
pp.tag = function (d) { this.log = this.log * 10 + d; return d; };
pp.take = function (a, b) { return this.log; };
pp.go = function () { return this.take(this.tag(1), this.tag(2)); };
export function test(): number { var p = new P(); return p.go(); }
`,
  `
var P = function P() { this.n = 0; };
var pp = P.prototype;
pp.down = function (n) { if (n <= 0) { return 0; } return n + this.down(n - 1); };
pp.even = function (n) { if (n === 0) { return 1; } return this.odd(n - 1); };
pp.odd = function (n) { if (n === 0) { return 0; } return this.even(n - 1); };
export function test(): number { var p = new P(); return p.down(10) * 100 + p.even(7) * 10 + p.odd(7); }
`,
  `
var bias = 7;
var adjust = function (k) { return k + bias; };
var P = function P(v) { this.v = v; };
var pp = P.prototype;
pp.add = function (k) { return this.v + adjust(k); };
pp.go = function (k) { return this.add(k); };
export function test(): number {
  var p = new P(1);
  var before = p.go(2);
  bias = 20;
  return before * 100 + p.go(2);
}
`,
  `
var bias = 4;
var adjust = function (k) { return k + bias; };
var P = function P(v) { this.v = v; };
var pp = P.prototype;
pp.add = function (k) { return this.v + k; };
pp.go = function (k) { return this.add(adjust(k)); };
export function test(): number {
  var p = new P(3);
  var before = p.go(2);
  bias = 10;
  return before * 100 + p.go(2);
}
`,
  `
var P = function P(n) { this.pos = n; };
var pp = P.prototype;
pp.bump = function (k) { this.pos = this.pos + k; return this.pos; };
pp.twice = function (k) { return this.bump(k) + this.bump(k); };
export function test(): number {
  var p = new P(0);
  var inside = p.twice(3);
  var plain = { pos: 100 };
  var viaCall = pp.bump.call(plain, 5);
  var viaApply = pp.bump.apply(plain, [7]);
  return inside * 100000 + viaCall * 100 + viaApply;
}
`,
  `
var P = function P(n) { this.pos = n; };
var pp = P.prototype;
pp.bump = function (k) { this.pos = this.pos + k; return this.pos; };
pp.call2 = function (k) { return this.bump(k); };
pp.bump = function (k) { this.pos = this.pos + k * 10; return this.pos; };
export function test(): number { var p = new P(0); return p.call2(3); }
`,
  `
var P = function P() { this.v = 0; };
var pp = P.prototype;
pp.two = function (a, b) { if (b === undefined) { return 1; } return 2; };
pp.under = function () { return this.two(1); };
pp.over = function () { return this.two(1, 2, 3); };
pp.exact = function () { return this.two(1, 2); };
export function test(): number { var p = new P(); return p.under() * 100 + p.over() * 10 + p.exact(); }
`,
  `
var P = function P(f) { this.hook = f; this.v = 5; };
var pp = P.prototype;
pp.hook = function () { return 1; };
pp.go = function () { return this.hook(); };
export function test(): number { var p = new P(function () { return 42; }); return p.go(); }
`,
  `
var P = function P() { this.v = 0; };
var pp = P.prototype;
pp.count = function (a) { return arguments.length + a; };
pp.go = function () { return this.count(5); };
export function test(): number { var p = new P(); return p.go(); }
`,
  `
var P = function P() { this.v = 3; };
var pp = P.prototype;
pp.get = function (k) { return this.v + k; };
pp.go = function () { return this.get?.(4); };
export function test(): number { var p = new P(); return p.go(); }
`,
  `
var P = function P(n) { this.pos = n; this.peer = null; };
var pp = P.prototype;
pp.bump = function (k) { this.pos = this.pos + k; return this.pos; };
pp.viaPeer = function (k) { return this.peer.bump(k); };
export function test(): number {
  var a = new P(0); var b = new P(100);
  a.peer = b;
  return a.viaPeer(5);
}
`,
  `
var P = function P(id) { this.id = id; this.trace = 0; };
var pp = P.prototype;
pp.mark = function () { this.trace = this.trace * 10 + this.id; return this.trace; };
pp.inner = function () { return this.mark(); };
pp.outer = function (other) { this.mark(); other.inner(); this.mark(); return this.trace * 1000 + other.trace; };
export function test(): number {
  var a = new P(1); var b = new P(2);
  return a.outer(b);
}
`,
  `
var P = function P(n) { this.pos = n; };
var pp = P.prototype;
pp.add = function (a, b) { return a + b + this.pos; };
pp.go = function () { return this.add(1.5, 2.25); };
export function test(): number { var p = new P(0.25); return p.go(); }
`,
  `
var P = function P() { this.v = 0; };
var pp = P.prototype;
pp.step = function (d) { this.v = this.v * 10 + d; };
pp.go = function () {
  this.step(1);
  var r = this.step(2);
  this.step(3);
  return this.v * 10 + (r === undefined ? 7 : 0);
};
export function test(): number { var p = new P(); return p.go(); }
`,
  `
var P = function P() { this.v = 0; };
var pp = P.prototype;
pp.m0 = function (k) { this.v = this.v + k + 0; return this.v; };
pp.m1 = function (k) { this.v = this.v + k + 1; return this.v; };
pp.m2 = function (k) { this.v = this.v + k + 2; return this.v; };
pp.m3 = function (k) { this.v = this.v + k + 3; return this.v; };
pp.m4 = function (k) { this.v = this.v + k + 4; return this.v; };
pp.m5 = function (k) { this.v = this.v + k + 5; return this.v; };
pp.m6 = function (k) { this.v = this.v + k + 6; return this.v; };
pp.m7 = function (k) { this.v = this.v + k + 7; return this.v; };
pp.m8 = function (k) { this.v = this.v + k + 8; return this.v; };
pp.m9 = function (k) { this.v = this.v + k + 9; return this.v; };
pp.m10 = function (k) { this.v = this.v + k + 10; return this.v; };
pp.m11 = function (k) { this.v = this.v + k + 11; return this.v; };
pp.all = function () { return this.m0(1) + this.m1(1) + this.m2(1) + this.m3(1) + this.m4(1) + this.m5(1) + this.m6(1) + this.m7(1) + this.m8(1) + this.m9(1) + this.m10(1) + this.m11(1); };
export function test(): number { var p = new P(); return p.all(); }
`,
];

describe("#3683 S3: direct-call devirtualization", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith({ skipSemanticDiagnostics: true }, source);
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
