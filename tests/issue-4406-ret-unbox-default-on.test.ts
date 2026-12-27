// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
function P(n) { this.n = n; this.tag = "v="; }
var pp = P.prototype;
pp.eq   = function (x) { return this.n === x; };
pp.pred = function (x) { return this.eq(x) && this.eq(x); };

export function probe() { var p = new P(5); return ("" + p.pred(5)).length; }
`,
  `
function P(n) { this.n = n; this.tag = "v="; }
var pp = P.prototype;
pp.eq   = function (x) { return this.n === x; };
pp.pred = function (x) { return this.eq(x) && this.eq(x); };

export function probe() { var p = new P(5); return ("" + p.pred(7)).length; }
`,
  `
function P(n) { this.n = n; this.tag = "v="; }
var pp = P.prototype;
pp.eq   = function (x) { return this.n === x; };
pp.pred = function (x) { return this.eq(x) && this.eq(x); };

export function probe() { var p = new P(5); return typeof p.pred(5) === "boolean" ? 1 : 0; }
`,
  `
function P(n) { this.n = n; this.tag = "v="; }
var pp = P.prototype;
pp.eq   = function (x) { return this.n === x; };
pp.pred = function (x) { return this.eq(x) && this.eq(x); };

pp.show = function (x) { return this.tag + this.eq(x); };
export function probe() { var p = new P(5); return p.show(5).length; }
`,
  `
function P(n) { this.n = n; this.tag = "v="; }
var pp = P.prototype;
pp.num  = function (x) { return this.n + x; };
pp.show = function (x) { return this.tag + this.num(x); };
export function probe() { var p = new P(5); return p.show(5).length; }
`,
];

describe("#4406 Phase 4: the boolean-return ABI is on by default", () => {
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
