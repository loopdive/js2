// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8143 — on the Prepared path the global object's own properties include the Script's bindings wherever code can
// observe them: a global object that escapes (an alias, a sloppy function's `this`, a method call through it) makes
// every Script `var` its property, an Annex B block function's new var binding is one too (B.3.2.2: enumerable,
// writable, not configurable, `undefined` until the declaration is evaluated), and a key the Script's declarations
// and the realm's globals do not name is a proven own miss of the global object, read through its prototype.
// The expected answers are a Script's in a real global (a `vm` context or a function body is no such Script).
import { expect, it } from "vitest";
import { runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const runs = async (source: string) => expect(await runPrepared(source, runnerOptions())).toBe("returned");
const descriptor = (key: string, expected: string) =>
  `var d = Object.getOwnPropertyDescriptor(g, "${key}");
if (typeof d.value + d.enumerable + d.writable + d.configurable !== "${expected}") throw "descriptor";`;

it(
  "a Script var is a property of the global object an alias reaches",
  async () => {
    await runs(`var g = this; var x = 1; ${descriptor("x", "numbertruetruefalse")}
g.x = 2; if (x !== 2 || !Object.prototype.hasOwnProperty.call(g, "x") || delete g.x) throw 1;`);
    expect(await runPrepared(`var g = this; var x = 1; if (g.x !== 2) throw 1;`, runnerOptions())).toBe("threw");
  },
  SLOW,
);

it(
  "a sloppy function's this escapes the global object, whose unnamed keys are own misses",
  async () =>
    runs(`function G() { return this; } var x = 2; var g = G(); g.x = 3;
if (x !== 3 || !g.hasOwnProperty("x") || g.missing !== undefined || "missing" in g) throw 1;`),
  SLOW,
);

it(
  "an Annex B block function's var binding is the global object's property",
  async () =>
    runs(`var g = this; var before = typeof f; var seen = g.f;
${descriptor("f", "undefinedtruetruefalse")}
{ function f() { return 7; } }
var keys = []; for (var k in g) if (k === "f" || k === "before") keys.push(k);
if (before !== "undefined" || seen !== undefined || f() !== 7 || g.f !== f) throw 1;
if (typeof Object.getOwnPropertyDescriptor(g, "f").value !== "function" || keys.sort().join() !== "before,f") throw 2;`),
  SLOW,
);

it(
  "an object literal method's sloppy this, a used Object.defineProperty result and a user defineProperty escape it",
  async () => {
    await runs(`var x = 1; var o = { m() { return this; } }; var f = o.m; var g = f(); g.x = 5; if (x !== 5) throw 1;`);
    await runs(
      `var x = 1; var g = Object.defineProperty(this, "k", {value: 1, configurable: true}); if (g.x !== 1) throw 1;`,
    );
    await runs(`var x = 1; var o = { defineProperty: function (obj, k) { return obj; } };
var g = o.defineProperty(this, "k"); if (g.x !== 1) throw 1;`);
  },
  SLOW,
);

it(
  "a strict function's this and a source method called through this do not escape it",
  async () => {
    await runs(`"use strict"; function G() { return this; } var x = 1; if (G() !== undefined || x !== 1) throw 1;`);
    await runs(`function P(v) { this.v = v; } P.prototype.get = function () { return this.v; };
P.prototype.twice = function () { return this.get() * 2; }; var total = 0;
for (var i = 1; i < 4; i++) total += new P(i).twice(); if (total !== 12 || this.total !== 12) throw 1;`);
  },
  SLOW,
);
