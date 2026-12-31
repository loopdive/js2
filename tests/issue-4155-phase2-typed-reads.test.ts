// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
function T(k) { this.keyword = k; this.beforeExpr = true; }
function P() { this.type = new T(41); this.pos = 0; }
var pp = P.prototype;
pp.readKeyword = function () { return this.type.keyword; };
pp.readFlag = function () { return this.type.beforeExpr ? 1 : 0; };
export function test() {
  const p = new P();
  return p.readKeyword() + p.readFlag();
}
`,
  `
function T(k) { this.keyword = k; this.beforeExpr = true; }
function P() { this.type = new T(41); this.pos = 0; }
var pp = P.prototype;
pp.bump = function () { this.type.keyword = this.type.keyword + 1; return this.type.keyword; };
pp.assignResult = function () { return (this.type.keyword = 7) + this.type.keyword; };
export function test() {
  const p = new P();
  return p.bump() * 100 + p.assignResult();
}
`,
  `
function T(k) { this.keyword = k; }
T.prototype.twice = function () { return this.keyword * 2; };
function P() { this.type = new T(21); }
var pp = P.prototype;
pp.callTwice = function () { return this.type.twice(); };
export function test() {
  const p = new P();
  return p.callTwice();
}
`,
  `
function T(k) { this.keyword = k; }
function P() { this.type = new T(40); }
var pp = P.prototype;
pp.stash = function () { this.type.extra = 2; return this.type.extra; };
pp.readKeyword = function () { return this.type.keyword; };
export function test() {
  const p = new P();
  const e = p.stash();
  const eTag = e === 2 ? 1 : e === undefined ? 2 : e === null ? 3 : 4;
  return eTag * 1000 + (p.readKeyword() === 40 ? 100 : 0);
}
`,
  `
function T(k) { this.keyword = k; if (k > 100) { this.opt = k; } }
function P(k) { this.type = new T(k); }
var pp = P.prototype;
pp.readOpt = function () { return this.type.opt === undefined ? -1 : this.type.opt; };
export function test() {
  const unset = new P(41);
  const set = new P(200);
  return unset.readOpt() * 1000 + set.readOpt();
}
`,
  `
function T(k) { this.keyword = k; }
function P() { this.type = new T(41); }
var pp = P.prototype;
pp.tryRead = function () { try { return this.type.keyword; } catch (e) { return -7; } };
pp.rawRead = function () { return this.type.keyword; };
export function test() {
  const p = new P();
  p.type = null;
  return p.tryRead();
}
export function test2() {
  const p = new P();
  return p.rawRead();
}
`,
];

describe("#4155 Phase 2: typed fnctor field reads (flag-gated)", () => {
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
