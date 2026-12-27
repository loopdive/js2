// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
var P = function P(startPos) { this.pos = startPos; this.start = 0; this.hits = 0; };
var pp = P.prototype;
pp.advance = function (n) { this.start = this.pos; this.pos += n; this.hits++; return this.pos; };
pp.run = function () { this.advance(1); this.advance(2); this.advance(4); return this.pos * 1000 + this.start * 10 + this.hits; };
var p = new P(0);
export function test(): number { return p.run(); }
`,
  `
var A = function A(n) { this.tag = n; };
var a = new A(1);
a.tag = 5;
export function test(): number { return 1; }
`,
  `
var A = function A(n) { this.width = n; };
var opts = { width: "wide" };
var a = new A(1);
a.width = 5;
export function test(): number { return typeof opts.width === "string" ? 1 : 0; }
`,
  `
var A = function A(n) { this.slot = n; };
var a = new A(1);
a.slot = "text";
export function test(): number { return typeof a.slot === "string" && a.slot === "text" ? 42 : -1; }
`,
  `
var A = function A(n, flag) { this.n = n; if (flag) { this.maybe = n; } };
var a = new A(1, 1);
a.maybe = 3;
a.n = 4;
export function test(): number { return 1; }
`,
  `
var A = function A(n) { this.gone = n; };
var a = new A(1); var b = new A(2);
a.gone = 3;
delete b.gone;
export function test(): number { return 1; }
`,
  `
var A = function A(n) { this.gone = n; };
var a = new A(1); var b = new A(2);
a.gone = 3;

export function test(): number { return 1; }
`,
  `
var A = function A(v) { this.flag = v; };
var a = new A(1); var b = new A(0);
a.flag = true; b.flag = false;
export function test(): number { return (b.flag === false ? 10 : 0) + (a.flag === true ? 5 : 0); }
`,
  `
var A = function A(n, k) { this.n = n; this[k] = "surprise"; };
var a = new A(1, "n");
a.n = 4;
export function test(): number { return 1; }
`,
  `
var A = function A(n, k) { this.n = n; };
var a = new A(1, "n");
a.n = 4;
export function test(): number { return 1; }
`,
  `
var A = function A(n) { this.n = n; };
function copy(src) { var dst = new A(0); for (var prop in src) { dst[prop] = src[prop]; } return dst; }
var a = new A(1);
a.n = 5;
export function test(): number { var c = copy(a); return typeof c.n === "number" ? 1 : 0; }
`,
  `
var A = function A(n) { this.a = n; this.b = n; };
var pp = A.prototype;
pp.viaTwin = function () { this.a = this.a + 10; this.b += 3; this.a++; return this.a * 100 + this.b; };
function viaDispatch(o) { o.a = o.a + 10; o.b += 3; o.a++; return o.a * 100 + o.b; }
var x = new A(1); var y = new A(1);
export function test(): number { var t = x.viaTwin(); var d = viaDispatch(y); return t === d ? t : -1; }
`,
  `
var P = function P(startPos) { this.pos = startPos; };
var pp = P.prototype;
pp.bump = function (n) { this.pos += n; return this.pos; };
var p = new P(0);
export function test(): number { return p.bump(2) + p.bump(3); }
`,
  `
var P = function P(startPos) { this.pos = startPos; };
var pp = P.prototype;
pp.kind = function () { return typeof this.pos === "number" && this.pos === 5 ? 1 : 0; };
var warm = new P(0);
warm.pos = 1;
var p = new P("5");
export function test(): number { return p.kind(); }
`,
  `
var P = function P(startPos) { this.pos = startPos; };
var p = new P(0);
p.pos = 7;
export function test(): number {
  var viaComputed = p["pos"];
  var d = Object.getOwnPropertyDescriptor(p, "pos");
  var keys = Object.keys(p);
  return (viaComputed === 7 ? 1 : 0)
    + (Object.prototype.hasOwnProperty.call(p, "pos") ? 2 : 0)
    + (d !== undefined && d.value === 7 ? 4 : 0)
    + (keys.length === 1 && keys[0] === "pos" ? 8 : 0)
    + (JSON.stringify(p) === "{\\"pos\\":7}" ? 16 : 0);
}
`,
  `
var P = function P(startPos) { this.pos = startPos; };
var p = new P(0);
p.pos = 9;
export function test(): number {
  var sum = 0; var seen = 0;
  for (var k in p) { seen++; sum += p[k]; }
  return seen * 100 + sum;
}
`,
  `
var P = function P(startPos) { this.pos = startPos; };
var p = new P(0);
p.pos = 1;
export function test(): number { return 1; }
`,
];

describe("#3683 S4a: numeric fnctor field promotion", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith({ skipSemanticDiagnostics: true }, source);
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
