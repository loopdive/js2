// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
var P = function P() { this.v = 0; };
var pp = P.prototype;
pp.m = function (a, b = 5) { return a * 10 + b; };
pp.one = function () { return this.m(1); };
pp.two = function () { return this.m(1, 2); };
export function test(): number { var p = new P(); return p.one() * 1000 + p.two(); }
`,
  `
var P = function P() { this.v = 0; };
var pp = P.prototype;
// 1 = "the default fired", 2 = "the argument came through as given". The
// discriminator is deliberately computed INSIDE the callee: returning the raw
// \`null\` instead would compare lanes on the null-return coercion, which is a
// separate (and pre-existing) divergence.
pp.m = function (a, b = 5) { if (b === 5) { return 1; } return 2; };
pp.padded = function () { return this.m(1); };
pp.explicitNull = function () { return this.m(1, null); };
pp.explicitUndef = function () { return this.m(1, undefined); };
export function test(): number {
  var p = new P();
  return p.padded() * 100 + p.explicitNull() * 10 + p.explicitUndef();
}
`,
  `
var P = function P() { this.v = 0; };
var pp = P.prototype;
pp.m = function (a, b, c) {
  var n = 0;
  if (b === undefined) { n = n + 20; }
  if (c === undefined) { n = n + 3; }
  return a + n;
};
pp.go = function () { return this.m(100); };
export function test(): number { var p = new P(); return p.go(); }
`,
  `
var P = function P() { this.v = 7; };
var pp = P.prototype;
pp.m = function (a, b, c) {
  if (a === undefined && b === undefined && c === undefined) { return this.v; }
  return 0;
};
pp.go = function () { return this.m(); };
export function test(): number { var p = new P(); return p.go(); }
`,
  `
var P = function P() { this.n = 0; };
var pp = P.prototype;
pp.tick = function () { this.n = this.n + 1; return 7; };
pp.m = function (a, b = this.tick()) { return a * 10 + b; };
pp.go = function () {
  var padded = this.m(1);
  var supplied = this.m(2, 3);
  return padded * 10000 + supplied * 100 + this.n;
};
export function test(): number { var p = new P(); return p.go(); }
`,
  `
var P = function P() { this.v = 0; };
var pp = P.prototype;
pp.down = function (n, acc) {
  if (acc === undefined) { acc = 0; }
  if (n <= 0) { return acc; }
  return this.down(n - 1, acc + n);
};
pp.even = function (n, depth) { if (n === 0) { return 1; } return this.odd(n - 1); };
pp.odd = function (n, depth) { if (n === 0) { return 0; } return this.even(n - 1); };
pp.go = function () { return this.down(5) * 100 + this.even(7) * 10 + this.odd(7); };
export function test(): number { var p = new P(); return p.go(); }
`,
  `
var P = function P() { this.v = 0; };
var pp = P.prototype;
pp.m = function (a: number, b: number = 5): number { return a * 10 + b; };
pp.one = function () { return this.m(1); };
pp.two = function () { return this.m(1, 2); };
export function test(): number { var p = new P(); return p.one() * 1000 + p.two(); }
`,
  `
var P = function P() { this.v = 0; };
var pp = P.prototype;
pp.m = function (a: number, b: number): number { if (b !== b) { return 1; } return 2; };
pp.under = function () { return this.m(1); };
pp.exact = function () { return this.m(1, 2); };
export function test(): number { var p = new P(); return p.under() * 10 + p.exact(); }
`,
  `
var P = function P() { this.v = 0; };
var pp = P.prototype;
pp.two = function (a, b) { if (b === undefined) { return 1; } return 2; };
pp.over = function () { return this.two(1, 2, 3); };
pp.under = function () { return this.two(1); };
export function test(): number { var p = new P(); return p.over() * 10 + p.under(); }
`,
  `
var P = function P() { this.v = 0; };
var pp = P.prototype;
pp.pad = function (a, b) { if (b === undefined) { return 1; } return 2; };
pp.count = function (a, b, c) { return arguments.length; };
pp.go = function () {
  var x = this.pad(1);
  var y = this.count(1, 2);
  var z = this.pad(1);
  return x * 100 + y * 10 + z;
};
export function test(): number { var p = new P(); return p.go(); }
`,
  `
var P = function P(n) { this.pos = n; };
var pp = P.prototype;
pp.bump = function (k, extra) { if (k === undefined) { k = 1; } this.pos = this.pos + k; return this.pos; };
pp.inside = function () { return this.bump(); };
export function test(): number {
  var p = new P(0);
  var a = p.inside();
  var plain = { pos: 100 };
  var b = pp.bump.call(plain);
  var c = pp.bump.apply(plain, [5]);
  return a * 1000000 + b * 1000 + c;
}
`,
  `
var P = function P() { this.v = 0; };
var pp = P.prototype;
pp.two = function (a, b) { if (b === undefined) { return 1; } return 2; };
pp.exact = function () { return this.two(1, 2); };
export function test(): number { var p = new P(); return p.exact(); }
`,
  `
var P = function P() { this.v = 0; };
var pp = P.prototype;
pp.two = function (a, b) { if (b === undefined) { return 1; } return 2; };
pp.under = function () { return this.two(1); };
pp.exact = function () { return this.two(1, 2); };
export function test(): number { var p = new P(); return p.under() * 10 + p.exact(); }
`,
  `
var P = function P() { this.v = 0; };
var pp = P.prototype;
pp.m = function (a, b = 5) { return a * 10 + b; };
pp.go = function () { return this.m(1); };
export function test(): number { var p = new P(); return p.go(); }
`,
  `
var P = function P() { this.v = 0; };
var pp = P.prototype;
pp.m = function (a, b, c) { if (b === undefined) { return a; } return 0; };
pp.go = function () { return this.m(1) + this.m(1) + this.m(1) + this.m(1) + this.m(1) + this.m(1) + this.m(1) + this.m(1) + this.m(1) + this.m(1); };
export function test(): number { var p = new P(); return p.go(); }
`,
];

describe("#3683 S3b: arity-padding trampolines", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith({ skipSemanticDiagnostics: true }, source);
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
