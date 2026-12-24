// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7354 M1, C1 — primitive reads can only assume pristine prototypes where the program
// cannot obtain them. Routes to unsupported prototypes must still refuse or abort.
// For reachable prototypes, exercise the actual realm identity instead (#7979).
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";
import { abortBodies, abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const options = (): Test262CompileOptions =>
  ({
    wholeProgram: Object.freeze({ kind: "prepared-program-required" as const, version: 1 as const }),
    backend: "wasmgc",
    target: "standalone",
    sourceMap: false,
    optimize: false,
    emitWat: false,
    fileName: "test.js",
    allowJs: true,
  }) as Test262CompileOptions;

afterEach(() => vi.restoreAllMocks());

// (#7561) A wrapper prototype is obtainable (`String.prototype`, `new String(…)`): a primitive of that kind then reads
// through the realm's prototype (tests/issue-7561-wrappers.test.ts). (#7352) So is `Array.prototype`, which is on no
// primitive's and no function's chain (tests/issue-7352-arrays.test.ts). (#7574) So is `Object.prototype`, which every
// primitive reads through where it is (tests/issue-7574-object-value.test.ts). (#7557) So is `Function.prototype`
// (tests/issue-7557-function-call.test.ts). Every other built-in prototype is not.
describe("#7354 M1 — Prepared access to built-in prototypes", () => {
  it("Reflect.getPrototypeOf returns the realm's Object.prototype for a plain object", async () => {
    const source = "function f(){ return Reflect.getPrototypeOf({}); }";
    expect(await abortBodies(source + " f();")).toEqual([]);
    await agreesWithNode(source + ' var out = f() === Object.prototype ? "same" : "different";');
  }, 180_000);

  // (#8266, #8474) Read from Number.prototype, which this program does not hold: it stops at the read.
  it("aborts at a number literal's constructor", async () => {
    await abortsAtRunTime(
      "function f(){ return (1).constructor; } f();",
      runnerOptions(),
      "member read 'constructor' of a number needs Number.prototype's properties",
    );
  }, 180_000);

  // `undefined` and `null` answer these reads (the TypeError), so the kinds that would reach a prototype abort.
  it.each([
    ["a dynamic value's __proto__", "function f(v){ return v.__proto__; } f(1);"],
    ["a dynamic value's constructor", "function f(v){ return v.constructor; } f(1);"],
    // (#7354 P1) The routes a populated Object.prototype method opens: it is a built-in function object, and every key
    // that would lead from it to Function aborts; (#7557) its `call` is the realm's Function.prototype.call.
    ...["({})", "1"].map((receiver): [string, string] => [
      `a method of ${receiver}'s constructor`,
      `var fv = function(){ return 1; }; fv(); function f(v){ return v.hasOwnProperty.constructor; } f(${receiver});`,
    ]),
    // (#7354 G1) The Error family's values and prototypes are the program's to read and write, but none leads on to
    // Function.
    [
      "the Error family's TypeError.constructor",
      "var fv = function(){ return 1; }; fv(); function f(){ return TypeError.constructor; } f();",
    ],
    // (#7930) Object.getPrototypeOf answers a primitive only through a wrapper prototype the program already obtains.
    ["Object.getPrototypeOf of a primitive", "function f(){ return Object.getPrototypeOf(1); } f();"],
  ])("ends %s at the run-time abort", (_label, source) => abortsAtRunTime(source), 180_000);

  // (#8903) The accessor `__proto__` answers the prototype the realm holds, whose identity shows.
  it(
    "answers __proto__ of a built-in function and of an Error prototype",
    () =>
      agreesWithNode(
        `var fv = function(){ return 1; }; fv(); function f(v){ return v.hasOwnProperty.__proto__; }
        var out = [f({}) === Function.prototype, f(1) === Function.prototype, TypeError.__proto__ === Error,
          Error.prototype.__proto__ === Object.prototype].join();`,
      ),
    180_000,
  );

  // (#8505) node's global object has a prototype of its host's between itself and Object.prototype.
  it(
    "answers the global object's prototype with an object whose chain ends at Object.prototype",
    () =>
      agreesWithNode(
        "function f(){ return Object.getPrototypeOf(globalThis); } var out = typeof f() + (f() !== null) + Object.prototype.isPrototypeOf(globalThis);",
      ),
    180_000,
  );
});
