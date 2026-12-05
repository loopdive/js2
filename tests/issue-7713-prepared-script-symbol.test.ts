// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7713) The global `Symbol` in Script goal: a Script program uses #7773's native `Symbol` and `Symbol.iterator`
// key when no source can replace the global binding, its own `this` (the global object) included.
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

// acorn's last statement. Its `pp[Symbol.iterator] = function …` spelling, a late-bound expando function on a Script
// global, crashes TypeScript 5.9.3's checker (`getLateBoundSymbol` of a symbol without a parent): the prototype is
// written through `P.prototype` here.
const ACORN_SHAPE = `var out = "";
  function P() {}
  var pp = P.prototype;
  if (false) { this.x = 1; }
  if (typeof Symbol !== "undefined") {
    P.prototype[Symbol.iterator] = function () {
      var self = this;
      return { next: function () { return { done: self instanceof P }; } };
    };
  }
  var p = new P();
  out += typeof Symbol + typeof pp[Symbol.iterator] + (p[Symbol.iterator] === pp[Symbol.iterator]);`;

// The Script's `this` escapes, but no write in the program may store the key "Symbol".
const ESCAPING_THIS = `var out = "";
  var g = this;
  if (false) { g.y = 1; }
  if (typeof Symbol !== "undefined") { out += "has "; }
  out += typeof Symbol;`;

it.each([ACORN_SHAPE, ESCAPING_THIS])(
  "uses the global Symbol in a Script that cannot replace it: %#",
  async (body) => {
    await agreesWithNode(body, true, runnerOptions());
  },
  240_000,
);

const GUARDED_WRITE = `var o = {}; if (typeof Symbol !== "undefined") { o[Symbol.iterator] = 1; }`;
const NOT_IN_SCOPE = 'identifier "Symbol" is not in scope';

it.each([
  ["var Symbol;", "a program that names 'Symbol' has no Prepared intrinsic"],
  ["function Symbol() {}", NOT_IN_SCOPE],
  ["if (false) Symbol = 1;", 'assignment to undeclared identifier "Symbol"'],
  ["if (false) this.Symbol = 1;", NOT_IN_SCOPE],
  ["if (false) globalThis.Symbol = 1;", 'identifier "globalThis" is not in scope'],
  ["var f = function () { this.Symbol = 1; }; if (false) f();", NOT_IN_SCOPE],
  ['var k = "x"; if (false) this[k] = 1;', NOT_IN_SCOPE],
  ['var g = this; if (false) g["Sym" + "bol"] = 1;', NOT_IN_SCOPE],
  ["var g = this; if (false) g.Symbol = 1;", NOT_IN_SCOPE],
  ['if (false) eval("1");', NOT_IN_SCOPE],
])("keeps the refusal where the Script can replace the global Symbol: %s", async (hazard, message) => {
  expect(await refusal(`${hazard} ${GUARDED_WRITE}`, runnerOptions())).toContain(message);
});

it("aborts where a sloppy function's plain call would write the global object", async () => {
  await abortsAtRunTime(
    `var f = function (k) { this[k] = 1; }; f("Symbol"); ${GUARDED_WRITE}`,
    runnerOptions(),
    "a sloppy-mode this that is not an object: needs the global object or a wrapper",
    (source) => runInNewContext(source, {}),
  );
}, 240_000);
