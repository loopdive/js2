// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";

afterEach(() => vi.restoreAllMocks());

it(
  "calls once before the RHS or any coercion",
  () =>
    agreesWithNode(
      `
var out = "";
function f(){out += "f";return {valueOf(){out += "v";return 1;}};}
function g(){out += "g";return 3;}
try { (f()) = g(); } catch(e) {out += e instanceof ReferenceError;}
try { f() *= g(); } catch(e) {out += e instanceof ReferenceError;}
try { ++f(); } catch(e) {out += e instanceof ReferenceError;}
try { f()--; } catch(e) {out += e instanceof ReferenceError;}
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "preserves the original exception in value position",
  () =>
    agreesWithNode(
      `
var out = "";
function fail(){out += "f";throw 42;}
try { var value = (fail() = 3); } catch(e) {out += e;}
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "runs only live loop targets",
  () =>
    agreesWithNode(
      `
var out = "";
function f(){out += "f";return 1;}
for (f() in {}) {out += "b";}
for (f() of []) {out += "b";}
try {for(f() in {a:1,b:2}){ out += "b"; }} catch(e){out += e instanceof ReferenceError;}
try {for(f() of [1,2]){ out += "b"; }} catch(e){out += e instanceof ReferenceError;}
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "uses the with binding and its receiver",
  () =>
    agreesWithNode(
      `
var out = "";
function f(){out += "outer";}
var o = {f:function(){out += this === o ? "inner" : "wrong";}};
with(o){try { f() = 1; } catch(e) {out += e instanceof ReferenceError;}}
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "closes an iterator once after reading the value and evaluating the target",
  () =>
    agreesWithNode(
      `
var out = "";
var iterable = {}, seen = false;
iterable[Symbol.iterator] = function() {return {
 next:function(){if(seen)return {done:true};seen=true;out += "n";return {done:false,get value(){out += "v";return 1;}};},
 return:function(){out += "r";return {};}
};};
function f(){out += "f";}
try {for(f() of iterable){out += "b";}} catch(e){out += e instanceof ReferenceError;}
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it.each([
  ['"use strict"; f() = 1;', "Invalid left-hand side"],
  ["f() ||= 1;", "Invalid left-hand side"],
  ["f?.() = 1;", "Optional chaining is not valid in the left-hand side"],
])(
  "rejects %s before execution",
  async (source, diagnostic) => {
    const result = await compileAfterRpc(source, runnerOptions());
    expect(result.success).toBe(false);
    expect(result.errors.some((error) => error.message.includes(diagnostic))).toBe(true);
  },
  180000,
);
