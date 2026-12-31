// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
function P(n) { this.n = n; }
var pp = P.prototype;
pp.takeFlag = function (flag) { return (typeof flag).length; };
pp.drive = function () { return this.takeFlag(this.n > 3) + this.takeFlag(false); };
function inner() { var p = new P(5); return p.drive(); }
export function run() { return inner(); }
`,
  `
function P(n) { this.n = n; }
var pp = P.prototype;
pp.takeFlag = function (flag) { return (typeof flag).length; };
pp.drive = function () { return this.takeFlag(this.n > 3) + this.takeFlag(7); };
function inner() { var p = new P(5); return p.drive(); }
export function run() { return inner(); }
`,
  `
function P(n) { this.n = n; }
var pp = P.prototype;
pp.takeFlag = function (flag) { if (flag) { flag = "x"; } return (typeof flag).length; };
pp.drive = function () { return this.takeFlag(this.n > 3) + this.takeFlag(false); };
function inner() { var p = new P(5); return p.drive(); }
export function run() { return inner(); }
`,
  `
function P(n) { this.n = n; }
var pp = P.prototype;
pp.takeFlag = function (flag) { return flag ? 1 : 0; };
pp.drive = function () { return this.takeFlag(this.n > 3) + this.takeFlag(false); };
function inner() { var p = new P(5); return p.drive(); }
export function run() { return inner(); }
`,
  `
function P(n) { this.n = n; }
var pp = P.prototype;
pp.takeFlag = function (flag) { return flag ? 1 : 0; };
pp.drive = function () { return this.takeFlag(this.n > 3) * 10 + this.takeFlag(false); };
function inner() { var p = new P(5); return p.drive(); }
export function run() { return inner(); }
`,
];

describe("#4406 Phase 3: boolean parameter slots", () => {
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
