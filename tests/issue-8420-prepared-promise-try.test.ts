// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #8420: Promise.try on the Prepared path. The printed lines agree with node once the jobs have run. */
import { afterEach, it, vi } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;

it(
  "calls its callback at once with the arguments and settles with what it returns or throws",
  async () =>
    printsAsNode(`Promise.try(function (a, b) { "use strict"; print("args " + a + b + arguments.length + (this === undefined)); return a + b; }, 1, 2, 3).then(function (v) { print("value " + v); });
Promise.try(function () { throw "no"; }).then(null, function (e) { print("thrown " + e); });
Promise.try(1).then(null, function (e) { print("not callable " + (e instanceof TypeError)); });
Promise.try().then(null, function (e) { print("absent " + (e instanceof TypeError)); });
print("sync");`),
  SLOW,
);

// The specification changed (#10096): a promise of the class is the answer itself, where node still wraps it.
it(
  "answers a promise of its class, and adopts one of another",
  async () =>
    printsAsNode(
      `var inner = Promise.reject("inner"); class Other extends Promise {}
print(Promise.try(function () { return inner; }) === inner);
print(Other.try(function () { return inner; }) === inner);
inner.then(null, function (e) { print("rejected " + e); });`,
      ["wasmgc"],
      "Promise.try = function (f, ...args) { try { return this.resolve(f(...args)); } catch (e) { return this.reject(e); } };",
    ),
  SLOW,
);

it(
  "through a value: any number of arguments, another constructor and a this that is none",
  async () =>
    printsAsNode(`var attempt = Promise.try;
print(attempt.name + attempt.length);
function count() { return arguments.length + "/" + arguments[5]; }
attempt.call(Promise, count, 1, 2, 3, 4, 5, 6, 7).then(function (v) { print("many " + v); });
attempt.apply(Promise, [count]).then(function (v) { print("none " + v); });
function C(executor) { executor(function (v) { print("C resolve " + v); }, function (e) { print("C reject " + e); }); }
print(attempt.call(C, function () { return 1; }) instanceof C);
attempt.call(C, function () { throw 2; });
[undefined, null, 86, "string", true, {}].forEach(function (ctor) {
  try { attempt.call(ctor, count); } catch (e) { print("this " + (e instanceof TypeError)); }
});`),
  SLOW,
);

it(
  "an error of the capability's own function reaches the caller and settles nothing else",
  async () =>
    printsAsNode(`function R(executor) {
  executor(
    function (v) { print("res " + v); if (v === "bad") throw new Error("boom"); },
    function (e) { print("rej " + e.message); if (e.message === "bad") throw new Error("bang"); },
  );
}
R.try = Promise.try;
[
  function () { return "good"; },
  function () { return "bad"; },
  function () { throw new Error("good"); },
  function () { throw new Error("bad"); },
].forEach(function (callback) {
  try { R.try(callback); print("returned"); } catch (e) { print("threw " + e.message); }
});`),
  SLOW,
);
