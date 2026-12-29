// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

// A strict program with at least 128 written names and constructors selected at run time uses wide records.
const names = Array.from({ length: 128 }, (_, i) => `o.k${i} = ${i};`).join(" ");
// A single write or a three-field group after this prefix reaches the fill limit.
const prefix = Array.from({ length: 18 }, (_, i) => `this.p${i} = ${i % 3 ? i : "n"};`).join(" ");
const source = `"use strict";
(function (o) { ${names} delete o.k0; })({});
var out = "";
function Flags(n) {
  this.q = n;
  this.r = null;
  this.a = n;
  this.b = true;
  this.c = null;
  var d = false;
  this.d = d;
  this.e = n;
  out += "local" + d;
}
function __box_boolean(v) { out += "call" + v; if (v === 2) throw "stop"; return !v; }
function Effect(n) { this.q = n; this.r = n; this.a = n; this.b = false; this.c = __box_boolean(n); this.d = true; }
function Fresh(n) { this.q = n; this.r = n; this.a = n; this.b = true; this.c = {}; this.d = false; }
function Leading(n) { this.a = true; this.b = n; this.c = n; }
function Full(n) { ${prefix} this.flag = false; }
function Across(n) { ${prefix} this.flag = true; this.end = n; this.more = null; }
function Duplicate(n) { this.a = n; this.b = 1; this.c = null; this.d = true; this.b = n; this.e = null; }
var makers = [Flags, Effect, Fresh, Leading, Full, Across, Duplicate];
function make(i, n) { return new (makers[i])(n); }
function run() {
  for (var n = 0; n < 3; n++) {
    try {
      var r = make(0, n);
      out += Object.keys(r).join() + "/" + r.a + "/" + r.b + "/" + r.c + "/" + r.d + "/" + r.e;
      out += make(1, n).c;
    } catch (e) { out += "threw" + e; }
  }
}
run();
Object.defineProperty(Flags.prototype, "d", {
  configurable: true, set: function (v) { out += "set" + v + this.b + ("e" in this); if (this.a === 1) throw "setter"; }
});
run();
delete Flags.prototype.d;
run();
out += make(2, 1).c === make(2, 2).c;
out += make(3, 5).a;
for (var i = 4; i < makers.length; i++) {
  for (var j = 0; j < 3; j++) {
    var obj = make(i, j);
    out += Object.keys(obj).join() + "/" + obj.flag + "/" + obj.end + "/" + obj.d + "/" + obj.b;
  }
}`;

it("fills both Boolean literals and preserves later reads, ordered setter effects and exceptions", async () => {
  const expected = freshRealmOut(source);
  const result = await compileAfterRpc(`${source}\nif (out !== ${JSON.stringify(expected)}) throw 1;`, {
    ...runnerOptions(),
    emitWat: true,
  });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  const { instance } = instantiatePreparedArtifact(result);
  (instance.exports.__module_init as () => void)();
  const calls = (name: string) => watCallTargets(result.wat!, watFunction(result.wat!, name));
  const fill = "__fill_wide_record_";
  const fills = (name: string) =>
    calls(name)
      .filter((call) => call.startsWith(fill))
      .map((call) => call.slice(fill.length).split("_").length);
  expect(fills("Flags")).toEqual([7]);
  expect(fills("Effect")).toEqual([4]);
  expect(fills("Fresh")).toEqual([4]);
  expect(fills("Leading")).toEqual([]);
  // The repeated b invalidates the entire second group, including d.
  expect(fills("Duplicate")).toEqual([3]);
  for (const [name, width] of [
    ["Full", 19],
    ["Across", 21],
  ] as const) {
    expect(fills(name)).toEqual([width]);
    const body = calls(name);
    const learner = body.indexOf("__learn_wide_fill");
    expect(learner).toBeGreaterThan(0);
    expect(body.slice(learner + 1).filter((call) => call.startsWith("__write_"))).toEqual([]);
  }
}, 180_000);
