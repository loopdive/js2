// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8821) Invoke(value, "then", …) on a primitive reads the `then` the primitive inherits, also in a program that holds
// a prototype a primitive reads through (spelling `getPrototypeOf` holds the root): it was the run-time abort there.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 240_000;

/** A constructor whose `resolve` answers its argument, so a combinator invokes `then` on the elements themselves. */
const P = `var log = [];
function P(executor) { executor(function () {}, function (e) { log.push("rejected " + (e instanceof TypeError)); }); }
P.resolve = function (v) { return v; };
`;

it.each([
  [
    "no `then`: Call's TypeError",
    `Object.getPrototypeOf(log);
[7, "s", true, 5n, Symbol("q"), null, undefined].forEach(function (v) { Promise.race.call(P, [v]); });
[5, undefined].forEach(function (v) {
  try { Promise.prototype.catch.call(v, 1); } catch (e) { log.push("catch " + (e instanceof TypeError)); }
});`,
  ],
  [
    "the root's, called with the primitive as `this`",
    `Object.prototype.then = function () { "use strict"; log.push(typeof this); };
Promise.race.call(P, [7, "s", true, Symbol("q")]);`,
  ],
  [
    "a wrapper prototype's: a method, a getter and a value that is no function",
    `Number.prototype.then = function (a, b) { return "then " + a + b; };
log.push(Promise.prototype.catch.call(5, 1));
Object.defineProperty(String.prototype, "then", {
  get: function () { "use strict"; log.push("get " + typeof this); return function () { log.push("called " + typeof this); }; },
});
Promise.all.call(P, ["a"]);
Boolean.prototype.then = 3;
Promise.allSettled.call(P, [true]);`,
  ],
])(
  "%s",
  async (_name, source) =>
    agreesWithNode(`${P}${source}\nvar out = log.join();`, false, runnerOptions(), freshRealmOut),
  SLOW,
);
