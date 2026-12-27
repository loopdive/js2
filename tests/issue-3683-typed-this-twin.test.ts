// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
var P = function P(n) { this.pos = n; this.acc = 0; };
var pp = P.prototype;
pp.step = function (k) { this.pos = this.pos + k; return this.pos; };
var p = new P(3);
export function test(): number { return p.step(4); }
`,
  `
var P = function P(n) { this.pos = n; };
var pp = P.prototype;
pp.get = function () { return this.pos; };
var p = new P(3);
export function test(): number { return p.get(); }
`,
  `
var P = function P(n) { this.pos = n; this.acc = 0; };
var pp = P.prototype;
pp.exercise = function (k) {
  this.acc = this.pos;      // plain write
  this.acc += k;            // compound
  this.pos++;               // postfix update
  --this.acc;               // prefix update
  this.acc = this.acc * 2;  // write from a read
  return this.acc + this.pos;
};
var p = new P(10);
export function test(): number { return p.exercise(5); }
`,
  `
var P = function P() { this.a = 5; this.b = 5; };
var pp = P.prototype;
pp.probe = function () { var post = this.a++; var pre = ++this.b; return post * 100 + pre; };
var p = new P();
export function test(): number { return p.probe(); }
`,
  `
var P = function P() { this.a = 0; };
var pp = P.prototype;
pp.probe = function () { var got = (this.a = 42); return got + this.a; };
var p = new P();
export function test(): number { return p.probe(); }
`,
  `
var P = function P(f) { this.base = 1; if (f) { this.maybe = 9; } };
var pp = P.prototype;
pp.probe = function () { return this.maybe === undefined ? 1 : 0; };
var set = new P(1);
var unset = new P(0);
export function test(): number { return unset.probe() * 10 + set.probe(); }
`,
  `
var P = function P() { this.a = 7; this.b = 1; };
var pp = P.prototype;
pp.readA = function () { return this.a === undefined ? -1 : this.a; };
var p = new P();
var before = p.readA();
delete p.a;
var after = p.readA();
export function test(): number { return before * 10 + (after === -1 ? 0 : 1); }
`,
  `
var P = function P() { this.v = 1; };
var pp = P.prototype;
pp.get = function () { return this.v; };
var p = new P();
var plain = { v: 99 };
export function test(): number { return p.get() * 100 + pp.get.call(plain); }
`,
  `
var P = function P() { this.n = 0; };
var pp = P.prototype;
pp.addAll = function (a, b) {
  if (b === undefined) { b = 100; }
  var total = 0;
  for (var i = 0; i < 3; i++) { total = total + a + b; }
  this.n = total;
  return this.n;
};
var p = new P();
export function test(): number { return p.addAll(1) + p.addAll(1, 2); }
`,
  `
var P = function P() { this.n = 2; };
var pp = P.prototype;
pp.viaNested = function () { var self = this.n; var f = function (x) { return x * 3; }; return f(self); };
var p = new P();
export function test(): number { return p.viaNested(); }
`,
  `
var P = function P() { this.n = 1; };
var pp = P.prototype;
pp.m = function () { return this.n; };
pp.m = function () { return this.n + 10; };
var p = new P();
export function test(): number { return p.m(); }
`,
  `
var P = function P() { this.n = 4; };
var pp = P.prototype;
pp.m = function () { return this.n; };
var p = new P();
export function test(): number { return p.m(); }
`,
];

describe("#3683 S2: typed-'this' twin", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith({ skipSemanticDiagnostics: true }, source);
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
