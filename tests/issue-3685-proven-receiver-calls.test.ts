// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
function P(v) { this.v = v; }
P.prototype.inc = function () { this.v = this.v + 1; return this.v; };
P.prototype.add = function (a, b) { return this.v + a + b; };

export function test() { var p = new P(0); var s = 0;
  for (var i = 0; i < 5; i++) { s = s + p.inc(); }
  return s; }
`,
  `
function P(v) { this.v = v; }
P.prototype.inc = function () { this.v = this.v + 1; return this.v; };
P.prototype.add = function (a, b) { return this.v + a + b; };

export function test() { var p = new P(1); return p.inc(); }
`,
  `
function P(v) { this.v = v; }
P.prototype.inc = function () { this.v = this.v + 1; return this.v; };
P.prototype.add = function (a, b) { return this.v + a + b; };

var log = 0;
function a() { log = log * 10 + 1; return 20; }
function b() { log = log * 10 + 2; return 300; }
export function test() { var p = new P(4); var r = p.add(a(), b()); return r * 1000 + log; }
`,
  `
function P(v) { this.v = v; }
P.prototype.inc = function () { this.v = this.v + 1; return this.v; };
P.prototype.add = function (a, b) { return this.v + a + b; };

var calls = 0;
export function test() { var p = new P(7); calls = 0; var r = p.inc(); return r * 10 + calls; }
`,
  `
function P(v) { this.v = v; }
P.prototype.inc = function () { this.v = this.v + 1; return this.v; };
P.prototype.add = function (a, b) { return this.v + a + b; };

P.prototype.twice = function () { return this.inc() + this.inc(); };
export function test() { var p = new P(0); return p.twice(); }
`,
  `
function P(v) { this.v = v; }
P.prototype.inc = function () { this.v = this.v + 1; return this.v; };
P.prototype.add = function (a, b) { return this.v + a + b; };

export function test() { var o = { inc: function () { return 42; } };
  var q = o; return q.inc(); }
`,
  `
function P(v) { this.v = v; }
P.prototype.inc = function () { this.v = this.v + 1; return this.v; };
P.prototype.add = function (a, b) { return this.v + a + b; };

function Q() { this.v = 99; }
Q.prototype.inc = function () { return 1000; };
export function test() { var p = new P(0); p = new Q(); return p.inc(); }
`,
];

describe("#3685 S3: proven-receiver devirtualization (standalone)", () => {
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
