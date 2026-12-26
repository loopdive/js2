// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

it(
  "materializes the inherited valueOf identity for presence, property reads and calls",
  () =>
    agrees(`
var obj = {};
var present = "valueOf" in obj;
var method = obj.valueOf;
var actual = obj.valueOf() === obj;
var other = {};
obj.valueOf = function () { return 7; };
var out = "" + present + ":" + (method === other.valueOf) + ":" + actual + ":" + obj.valueOf();
`),
  300_000,
);

it(
  "answers a definitive valueOf miss on a null-prototype object",
  () =>
    agrees(`
var obj = Object.create(null, {});
var before = "valueOf" in obj;
obj.valueOf = 7;
var out = "" + before + ":" + ("valueOf" in obj) + ":" + obj.valueOf;
`),
  300_000,
);

it(
  "preserves ToObject and the nullish TypeError on the inherited valueOf callable",
  () =>
    agrees(`
var obj = {};
var method = obj.valueOf;
var present = "valueOf" in obj;
var boxed = method.call(true);
var out = "" + present + ":" + (method.call(obj) === obj) + ":" + typeof boxed + ":" + (boxed.valueOf() === true);
try { method.call(null); } catch (e) { out += ":" + (e instanceof TypeError); }
`),
  300_000,
);

it(
  "uses the yielded presence key and preserves evaluation of both operands",
  () =>
    agrees(`
var trace = "";
var obj = {};
var present = (trace += "l", "valueOf") in (trace += "r", obj);
var number = +obj;
var out = "" + present + ":" + trace + ":" + (number !== number) + ":" + (obj.valueOf() === obj);
`),
  300_000,
);

it(
  "keeps an internal presence probe from materializing valueOf for unrelated coercion",
  () =>
    agrees(`
var obj = {};
function read(x) { return x.valueOf; }
var number = +obj;
var out = "" + (number !== number);
`),
  300_000,
);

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
  "finds the __proto__ accessor of Object.prototype, and misses it without a prototype (#9058)",
  () => agrees('var out = ["__proto__" in {}, "__proto__" in Object.create(null)].join();'),
  300_000,
);

it(
  "refuses a miss that could hide an unpopulated built-in even when the answer is discarded",
  () =>
    abortsAtRunTime(
      'var out = ""; var error = new Error("x"); var bound = TypeError.bind(null); "prepareStackTrace" in bound;',
      runnerOptions(),
      "property presence can depend on unpopulated realm properties",
      freshRealmOut,
    ),
  300_000,
);
