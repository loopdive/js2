// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7806) A late-bound Symbol-keyed expando function at Script top level (`pp[Symbol.iterator] = function …`, acorn's
// last statement) crashed TypeScript 5.9.3's checker when the dynamic-provenance walk asked for the type of the
// assignment or of the function expression. Syntax decides both, so the walk no longer asks.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, preparedOptions, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const PROTOTYPE_ALIAS = `var out = "";
  function P() {}
  var pp = P.prototype;
  pp[Symbol.iterator] = function () { return 1; };
  var p = new P();
  out += typeof pp[Symbol.iterator] + (p[Symbol.iterator] === pp[Symbol.iterator]);`;

const OBJECT_LITERAL = `var out = "";
  var o = {};
  o[Symbol.iterator] = function () {};
  out += typeof o[Symbol.iterator] === "function";`;

const NESTED_RECEIVER = `var out = "";
  var a = { b: {} };
  a.b[Symbol.iterator] = function () {};
  out += typeof a.b[Symbol.iterator] === "function";`;

const COMMA_WRAPPED = `var out = "";
  var o = {};
  (0, o[Symbol.iterator] = function () {});
  out += typeof o[Symbol.iterator] === "function";`;

it.each([PROTOTYPE_ALIAS, OBJECT_LITERAL, NESTED_RECEIVER, COMMA_WRAPPED])(
  "stores a late-bound Symbol-keyed function expando at Script top level: %#",
  async (body) => {
    await agreesWithNode(body, true, runnerOptions());
  },
  240_000,
);

const IN_FUNCTION = `var out = "";
  function run() {
    var o = {};
    o[Symbol.iterator] = function () {};
    return typeof o[Symbol.iterator];
  }
  out += run();`;

const THROUGH_PROTOTYPE = `var out = "";
  function P() {}
  P.prototype[Symbol.iterator] = function () { return 1; };
  out += typeof P.prototype[Symbol.iterator];`;

const NON_FUNCTION = `var out = "";
  var o = {};
  o[Symbol.iterator] = 1;
  out += o[Symbol.iterator];`;

it.each([IN_FUNCTION, THROUGH_PROTOTYPE, NON_FUNCTION])(
  "keeps the spellings that never crashed: %#",
  async (body) => {
    await agreesWithNode(body, true, runnerOptions());
  },
  240_000,
);

it("keeps the module-goal spelling", async () => {
  await agreesWithNode(`export {};\n${OBJECT_LITERAL}`, true, preparedOptions(), () => "true");
}, 240_000);
