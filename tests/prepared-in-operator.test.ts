// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

it(
  "walks inherited descriptors without reading a getter and distinguishes own undefined from absent",
  () =>
    agrees(`
var proto = { get inherited() { throw 3; } };
var child = Object.create(proto);
child.present = undefined;
var out = "" + ("inherited" in child) + ":" + ("present" in child) + ":" + ("absent" in child);
`),
  300_000,
);

it(
  "evaluates key and receiver once before converting the key, and never converts for a primitive",
  () =>
    agrees(`
var trace = "";
var key = { toString: function () { trace += "c"; return "present"; } };
function lhs() { trace += "l"; return key; }
function rhs(value) { trace += "r"; return value; }
var out = "" + (lhs() in rhs({ present: 1 })) + ":" + trace;
try { lhs() in rhs(0); } catch (e) { out += ":" + (e instanceof TypeError) + ":" + trace; }
`),
  300_000,
);

it(
  "stops after the first certified unresolvable operand",
  () =>
    agrees(`
var trace = "";
function sideEffect() { trace += "s"; return {}; }
try { (trace += "l", missingKey) in sideEffect(); } catch (e) { trace += e instanceof ReferenceError ? "R" : "E"; }
try { (trace += "k", "key") in (trace += "r", missingReceiver); } catch (e) { trace += e instanceof ReferenceError ? "R" : "E"; }
var out = trace;
`),
  300_000,
);

it(
  "refuses a miss that could hide an unpopulated built-in even when the answer is discarded",
  () =>
    abortsAtRunTime(
      'var out = ""; var object = {}; "__defineGetter__" in object;',
      runnerOptions(),
      "property presence can depend on unpopulated realm properties",
      freshRealmOut,
    ),
  300_000,
);
