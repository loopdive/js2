// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7354 G1 — what the Error family does not answer on the Prepared path, and why each is sound: a refusal by name or
// the run-time abort where JavaScript would answer, never a wrong value.
// - V8's own keys of Error (`captureStackTrace`, `stackTraceLimit`) refuse by name off a constructor: the realm
//   answers the specification, the engine beside it V8.
// - A shadowed or written name is no longer the realm's constructor: the existing rules refuse it.
// - The premise re-proof (`dynamic-error-constructors.ts`): a function's [[Prototype]] chain answers `false` to
//   `instanceof` / `isPrototypeOf`, but `%Error%` (a NativeError constructor's [[Prototype]]) is the abort.
// - Unproven global reads still refuse by name. A certified absent name throws at GetValue.
import { afterEach, describe, expect, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, gapText, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const CALLS = "\nvar k = function(){ return 1; }; k();";

describe("#7354 G1 — refusals by name", () => {
  it.each([
    [
      "Error.captureStackTrace",
      "var c = Error.captureStackTrace;",
      gapText("member read 'captureStackTrace' of an Error constructor (V8's own property)"),
    ],
    [
      "Error.stackTraceLimit",
      "var n = Error.stackTraceLimit;",
      gapText("member read 'stackTraceLimit' of an Error constructor (V8's own property)"),
    ],
    [
      "a script function named TypeError",
      "function TypeError(m){ this.m = m; } var o = new TypeError('q');",
      'ir/from-ast: unknown class "TypeError" in <module-init>',
    ],
    [
      "a write to TypeError",
      "TypeError = 1; var t = TypeError;",
      'ir/from-ast: assignment to undeclared identifier "TypeError" in <module-init>',
    ],
    [
      // The write itself has no lowering on this path; were it lowered, the name would not be pristine either.
      "a write through the global object",
      "globalThis.TypeError = 1; var t = TypeError;",
      'ir/from-ast: identifier "globalThis" is not in scope in <module-init>',
    ],
    [
      "an unproven global read",
      "var x = Iterator;",
      'ir/from-ast: identifier "Iterator" is not in scope in <module-init>',
    ],
  ])(
    "refuses %s",
    async (_label, source, text) => {
      expect(await refusal(source + CALLS, runnerOptions())).toContain(text);
    },
    SLOW,
  );
});

it(
  "#7354 G1 — answers a second argument (options.cause)",
  () => agreesWithNode("var e = new Error('m', { cause: 1 }); var out = e.message + e.cause + Object.keys(e).length;"),
  SLOW,
);

// (#8663) Both ended at the run-time abort before the realm's constructors were called through values.
it(
  "#7354 G1 — constructs and calls the constructor through a variable",
  () =>
    agreesWithNode(
      `var E = TypeError, R = RangeError; var out = new E("m") + String(R("n") instanceof RangeError);${CALLS}`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

describe("#7354 G1 — the run-time abort", () => {
  it.each([
    [
      "instanceof whose prototype is %Error%",
      "var F = function(){}; F.prototype = Error; var b = TypeError instanceof F;",
    ],
    ["isPrototypeOf with %Error% as this", "var b = Error.isPrototypeOf(TypeError);"],
  ])("ends %s at the abort", (_label, source) => abortsAtRunTime(source + CALLS, runnerOptions()), SLOW);
});

describe("#7354 G1 — a function's chain without %Error% answers false", () => {
  it(
    "instanceof and isPrototypeOf over functions",
    () =>
      agreesWithNode(
        `var f = function(){};
var out = String(f instanceof TypeError) + String(TypeError instanceof f) + String(TypeError instanceof Error)
  + String(Error.prototype.isPrototypeOf(TypeError)) + String(TypeError.prototype.isPrototypeOf(f))
  + String(Error instanceof f);` + CALLS,
        true,
        runnerOptions(),
      ),
    SLOW,
  );
});
