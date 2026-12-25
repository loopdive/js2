// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9416) `constructor` of a value that may be a function, in programs that do not name `Function`. */
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it.each([
  [
    "kind-of's test",
    `function ctorName(v) { return typeof v.constructor === "function" ? v.constructor.name : null; }
class A {}
class B extends A {}
var out = [function () {}, () => 1, A, B, new B(), Math.max, Object, ctorName.bind(null), {}, [], 1, "a", true, /x/]
  .map(ctorName).join();`,
  ],
  [
    "each kind of function",
    `var out = [function* () {}, async function () {}, async function* () {}]
  .map(function (f) { return f.constructor.name; }).join();`,
  ],
  [
    "a quoted key and an optional chain",
    `var out = [function () {}, null].map(function (f) { return f?.["constructor"]?.name; }).join();`,
  ],
  [
    "one an object pattern takes",
    `function name({ constructor: c }) { return c.name; }
var { constructor } = name, out = [name(name), name({}), constructor.name].join();`,
  ],
  [
    "the same object for each function, whose constructor it is itself",
    `function of(v) { return v.constructor; }
var F = of(of), out = [F === of(Math.max), of(F) === F, of(F.prototype) === F, of instanceof F, F.length].join();`,
  ],
  [
    "an own one, before and after it is deleted",
    `function f() {} f.constructor = 5;
class S { static constructor() { return 1; } }
function of(v) { var c = v.constructor; return typeof c === "function" ? c.name : c; }
var out = [of(f), of(S), delete f.constructor, of(f)].join();`,
  ],
  [
    "one the program replaces",
    `function f() {} Object.getPrototypeOf(f).constructor = 7;
function of(v) { return v.constructor; }
var out = String(of(f));`,
  ],
])("%s", (_name, body) => agreesWithNode(body, true, runnerOptions(), freshRealmOut), 60_000);
