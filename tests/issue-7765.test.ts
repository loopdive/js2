// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("reads the live root method and preserves own-property and accessor precedence on functions", async () => {
  await agreesWithNode(
    `function f() {}
var inherited = f.valueOf === Object.prototype.valueOf && f.valueOf() === f;
f.valueOf = function () { return 19; };
var own = f.valueOf();
delete f.valueOf;
var calls = 0;
Object.defineProperty(Function.prototype, "valueOf", { get: function () { calls++; return this; } });
var out = String(inherited && own === 19 && f.valueOf === f && calls === 1);`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 120_000);

it("provisions the root conversion when typeof Object is folded", async () => {
  await agreesWithNode(
    'function f() {} var out = typeof f.toLocaleString + ":" + typeof Object;',
    true,
    runnerOptions(),
  );
}, 120_000);

it("preserves the guard for an unheld Function.prototype constructor", async () => {
  await abortsAtRunTime(
    "function f() {} if (!(f instanceof f.constructor)) throw 31;",
    runnerOptions(),
    "member read 'constructor' of a function needs Function.prototype's properties",
  );
}, 120_000);
