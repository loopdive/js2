// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
function P(n) { this.n = n; }
var pp = P.prototype;
pp.eq = function (x) { return this.n === x; };
pp.pred = function (x) { return this.eq(x) && this.eq(x); };
function inner() { var p = new P(5); return ("" + p.pred(5)).length; }
export function run() { return inner(); }
`,
  `
function P(n) { this.n = n; }
var pp = P.prototype;
pp.eq = function (x) { return this.n === x; };
pp.pred = function (x) { return this.eq(x) && this.eq(x); };
function inner() { var p = new P(5); return (typeof p.pred(5)).length; }
export function run() { return inner(); }
`,
  `
function P(n) { this.n = n; }
var pp = P.prototype;
pp.eq = function (x) { return this.n === x; };
pp.pred = function (x) { return this.eq(x) && this.eq(x); };
function inner() { var p = new P(5); return JSON.stringify(p.pred(5)).length; }
export function run() { return inner(); }
`,
  `
function P(n) { this.n = n; }
var pp = P.prototype;
pp.eq = function (x) { return this.n === x; };
pp.pred = function (x) { return this.eq(x) && this.eq(x); };
function inner() { var p = new P(5); return p.pred(5) === true ? 1 : 0; }
export function run() { return inner(); }
`,
  `
function P(n) { this.n = n; }
var pp = P.prototype;
pp.eq = function (x) { return this.n === x; };
pp.pred = function (x) { return this.eq(x) && this.eq(x); };
function inner() { var p = new P(5); return ("" + p.pred(6)).length; }
export function run() { return inner(); }
`,
  `
function P(n) { this.n = n; }
var pp = P.prototype;
pp.eq = function (x) { return this.n === x; };
pp.pred = function (x) { return this.eq(x) && this.eq(x); };
function inner() { var p = new P(5); return p.pred(5) ? 1 : 0; }
export function run() { return inner(); }
`,
  `
function P(n) { this.n = n; }
var pp = P.prototype;
pp.eq = function (x) { return this.n === x; };
pp.pred = function (x) { if (x > 100) { return 7; } return this.eq(x) && this.eq(x); };
function inner() { var p = new P(5); return (p.pred(5) ? 1 : 0) + p.pred(200); }
export function run() { return inner(); }
`,
  `
function box(o) { return o.v; }
function pick(a, b, o) { return ((a === b) && box(o)) ? 11 : 22; }
export function run() {
  var o = { v: "yes" };
  return pick(1, 1, o) * 10000 + pick(1, 2, o) * 100 + pick(1, 1, { v: "" });
}
`,
  `
function box(o) { return o.v; }
function pick(o, d) { return (box(o) ?? box(d)) ? 11 : 22; }
export function run() { return pick({ v: "yes" }, { v: "no" }); }
`,
];

describe("#4406: boolean-return twins", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith(
        { fileName: "program.mjs", allowJs: true, skipSemanticDiagnostics: true },
        source,
      );
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
