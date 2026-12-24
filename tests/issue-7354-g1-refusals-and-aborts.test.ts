// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7354 G1 — what the Error family does not answer on the Prepared path, and why each is sound: a refusal by name or
// the run-time abort where JavaScript would answer, never a wrong value.
// - A shadowed or written name is no longer the realm's constructor: the existing rules refuse it.
// - The premise re-proof (`dynamic-error-constructors.ts`): a function's [[Prototype]] chain answers `false` to
//   `instanceof` / `isPrototypeOf`, but `%Error%` (a NativeError constructor's [[Prototype]]) is the abort.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  refusal,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const CALLS = "\nvar k = function(){ return 1; }; k();";

describe("#7354 G1 — refusals by name", () => {
  it.each([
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

it.each([
  // The name is read off the global object, which holds the written value.
  ["a write through the global object", "globalThis.TypeError = 1; var out = String(TypeError);"],
  ["a read of a global constructor", "var out = typeof Iterator;"],
])(
  "#7354 G1 — answers %s",
  (_label, source) => agreesWithNode(source + CALLS, true, runnerOptions(), freshRealmOut),
  SLOW,
);

it.each([
  ["new", "var E = TypeError; var out = String(new E('m'));"],
  ["a call", "var E = RangeError; var out = String(E('m'));"],
])("#7354 G1 — answers %s through a variable (#8720)", (_label, source) => agreesWithNode(source), SLOW);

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
