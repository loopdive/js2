// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7609 A1 — `this` at script level through the strict Prepared entry: the realm's global object, in sloppy and strict
// scripts alike. Node supplies the values and descriptors in a fresh Script realm. The kernel also has tests here for
// the runtime refusal on global keys it cannot resolve. Each agreement run checks that a wrong answer throws.
import { runInNewContext } from "node:vm";
import { afterEach, describe, it, vi } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  runnerOptions,
  scriptRealmOut,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;
const IDENTITY =
  "var g = this; function id(v){ return v; } function h(){ return g; } var o = { k: this };" +
  " var f = function(){ return g; }; var out = typeof this + (this === this ? 'a' : '-') + (g === this ? 'b' : '-')" +
  " + (id(this) === g ? 'c' : '-') + (o.k === this ? 'd' : '-') + (f() === this ? 'e' : '-') + (h() === this ? 'f' : '-')" +
  " + (this !== undefined ? 'g' : '-') + (this !== null ? 'h' : '-') + (!this ? '-' : 'i') + (this === o ? '-' : 'j')" +
  " + String(typeof g) + (typeof this === 'object' ? 'l' : '-') + (typeof this === 'function' ? '-' : 'm');";

describe("#7609 A1 — script-level this is the global object", () => {
  it.each([
    ["a sloppy script", IDENTITY],
    ["a strict script", `'use strict'; ${IDENTITY}`],
  ])(
    "%s: identity (also through a var, a parameter, a result, an object field and a closure), typeof, truthiness",
    (_label, body) => agreesWithNode(body, true, runnerOptions(), freshRealmOut),
    SLOW,
  );

  it.each([
    ["NaN", "d.value !== d.value"],
    ["Infinity", "d.value === 1 / 0"],
    ["undefined", "d.value === void 0"],
  ])(
    "exposes the immutable global %s through its own descriptor",
    (key, valueCheck) =>
      agreesWithNode(
        `var g = this, d = Object.getOwnPropertyDescriptor(g, "${key}");
         var out = String(${valueCheck}) + String(d.writable) + String(d.enumerable) + String(d.configurable);`,
        true,
        runnerOptions(),
        freshRealmOut,
      ),
    SLOW,
  );

  it(
    "leaves `this` in a method, a constructor, a nested closure and strict code without a receiver as it was",
    () =>
      agreesWithNode(
        "var g = this; var o = {k: 1}; o.m = function(){ return this.k; }; function F(){ this.k = 2; }" +
          " o.n = function(){ var self = this; var f = function(){ return self.k; }; return f(); };" +
          " o.same = function(v){ return v === g; }; var s = function(){ 'use strict'; return this; };" +
          " var out = String(o.m()) + String(new F().k) + String(o.n()) + (o.same(this) ? 'y' : 'n') + (s() === undefined ? 'u' : 'x');",
        true,
        runnerOptions(),
        freshRealmOut,
      ),
    SLOW,
  );

  it(
    "creates an ordinary property on a direct write through the script receiver",
    () =>
      agreesWithNode(
        'this.a1Probe = 1; var d = Object.getOwnPropertyDescriptor(this, "a1Probe"); var out = [d.value,d.writable,d.enumerable,d.configurable].join(",");',
        true,
        runnerOptions(),
        freshRealmOut,
      ),
    SLOW,
  );

  it.each([
    [
      "a declared Script var supplies the descriptor value",
      "var value = 17; var obj = {}; Object.defineProperty(obj, 'x', (this)); var out = String(obj.x);",
    ],
    [
      "a descriptor map reads the current value on each conversion",
      "this.value = 2; var a = Object.create(null, {x: (this)}); this.value = 9; var b = {}; Object.defineProperties(b, {y: globalThis}); var out = String(a.x) + ',' + String(b.y);",
    ],
    [
      "reads inherited descriptor fields through the live prototype",
      "var obj = {}; Object.defineProperty(Object.prototype, 'enumerable', {get: function(){ return true; }, configurable: true}); Object.defineProperty(obj, 'x', this); delete Object.prototype.enumerable; var out = String(Object.getOwnPropertyDescriptor(obj, 'x').enumerable);",
    ],
    [
      "an empty global descriptor creates a property with default attributes",
      "var obj = Object.create(null, {x: this}); var d = Object.getOwnPropertyDescriptor(obj, 'x'); var out = String(d.value) + String(d.writable) + String(d.enumerable) + String(d.configurable);",
    ],
  ])("%s", (_label, body) => agreesWithNode(body, true, runnerOptions(), freshRealmOut), SLOW);

  it.each([
    ["a read through a var holding it", "var o = {}; var g = this; var v = g.x;"],
    ["a read through a closure's capture", "var g = this; var f = function(){ return g.x; }; var v = f();"],
  ])(
    "ends %s at the run-time abort",
    (_label, source) => abortsAtRunTime(source, runnerOptions(), undefined, (body) => runInNewContext(body, {})),
    SLOW,
  );
  // (#8045) Its declarations and the keys writes create are known, so a for-in enumerates it.
  it(
    "answers a for-in over it",
    () =>
      agreesWithNode(
        'var o = {}; var out = ""; for (var k in this) out += k + ",";',
        true,
        runnerOptions(),
        scriptRealmOut,
      ),
    SLOW,
  );
});
