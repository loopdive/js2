// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7713) The global `Symbol` in Script goal: a Script program uses #7773's native `Symbol` and `Symbol.iterator`
// key when no source can replace the global binding, its own `this` (the global object) included.
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bodyReferencesOwnThis, ownThisEscapes } from "../src/shared/body-references-own-this.js";
import { ts } from "../src/ts-api.js";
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

it("uses the global Symbol in a Script that cannot replace it", async () => {
  await agreesWithNode(ACORN_SHAPE, true, runnerOptions());
}, 240_000);

const GUARDED_WRITE = `var o = {}; if (typeof Symbol !== "undefined") { o[Symbol.iterator] = 1; }`;
const NOT_IN_SCOPE = 'identifier "Symbol" is not in scope';

it.each([
  ["var Symbol;", "script var 'Symbol' binds the global's existing Symbol"],
  ["function Symbol() {}", NOT_IN_SCOPE],
  ["if (false) Symbol = 1;", 'assignment to undeclared identifier "Symbol"'],
  ["if (false) this.Symbol = 1;", NOT_IN_SCOPE],
  ["if (false) globalThis.Symbol = 1;", NOT_IN_SCOPE],
  ["var f = function () { this.Symbol = 1; }; if (false) f();", NOT_IN_SCOPE],
  ["var g = this; if (false) g.Symbol = 1;", NOT_IN_SCOPE],
])("keeps the refusal where the Script can replace the global Symbol: %s", async (hazard, message) => {
  expect(await refusal(`${hazard} ${GUARDED_WRITE}`, runnerOptions())).toContain(message);
});

// (#7934) `Symbol` is a realm global like `Array`: a write the pristine-name proof cannot see (a computed key on the
// global object, dynamic code) no longer refuses the program. Unrun, the program answers as node; run, the write on
// the Script global object is the run-time abort (`builtins:findOwn`), so the global `Symbol` is never replaced.
const UNSEEN_WRITES = ['var k = "Symbol"; W this[k] = 1;', 'var g = this; W g["Sym" + "bol"] = 1;'];
const SYMBOL_USE = `var o = {}; o[Symbol.iterator] = 1; var out = typeof Symbol + typeof Symbol("x") + o[Symbol.iterator];`;

it.each([...UNSEEN_WRITES, 'W eval("1");'])(
  "answers as node where an unseen write of the global never runs: %s",
  async (write) => {
    await agreesWithNode(`${write.replace("W", "if (false)")} ${SYMBOL_USE}`, true, runnerOptions());
  },
  240_000,
);

it.each(UNSEEN_WRITES)(
  "aborts where an unseen write of the global Symbol runs: %s",
  async (write) => {
    await abortsAtRunTime(`${write.replace("W ", "")} ${GUARDED_WRITE}`, runnerOptions(), undefined, (source) =>
      runInNewContext(source, {}),
    );
  },
  240_000,
);

// The Script's `this` in code a nested function or class leaves to its enclosing code. Each program refuses today for
// an unrelated reason (a computed key or a class definition no Prepared body lowers); the census below is what keeps
// them out of the Symbol proof.
const THIS_IN_ENCLOSING_PARTS = [
  "var g; var lit = { [(g = this, 'm')]() { return 1; } };",
  "var g; var lit = { get [(g = this, 'm')]() { return 1; } };",
  "var g; var C = class extends (g = this, Object) {};",
  "var g; class C { static [(g = this, 'm')] = 1; }",
  "var g; class C { [(g = this, 'm')]() {} }",
];

it.each(THIS_IN_ENCLOSING_PARTS)(
  "keeps the refusal where the Script's this escapes from a nested name: %s",
  async (body) => {
    expect(
      await refusal(`${body} var k = "Sym" + "bol"; if (false) g[k] = 1; ${GUARDED_WRITE}`, runnerOptions()),
    ).toBeDefined();
  },
);

describe("the own-this census sees the parts a nested function or class leaves to its enclosing code", () => {
  const sourceOf = (text: string) =>
    ts.createSourceFile("test.js", text, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS);
  const aliases = new Set(["globalThis"]);

  it.each(THIS_IN_ENCLOSING_PARTS)("the Script's this escapes: %s", (text) => {
    expect(ownThisEscapes(sourceOf(text), aliases)).toBe(true);
  });

  it.each([
    "var lit = { m() { var g = this; } };",
    "class C extends Object { m() { var g = this; } static x = this; }",
    "var lit = { [this.k]() {} };",
  ])("a this a nested function or class binds, or a static member read, stays: %s", (text) => {
    expect(ownThisEscapes(sourceOf(text), aliases)).toBe(false);
  });

  it("a function body reads its own this in a nested method's computed name", () => {
    const fn = sourceOf("function f() { return { [this.k]() {} }; }").statements[0] as ts.FunctionDeclaration;
    expect(bodyReferencesOwnThis(fn.body!)).toBe(true);
  });
});

// (#7737) A sloppy function's plain call binds the global object as `this`; its member write on the Script global object
// aborts (`builtins:findOwn`), so it never replaces the global `Symbol`.
it("aborts where a sloppy function's plain call writes the global object", async () => {
  await abortsAtRunTime(
    `var f = function (k) { this[k] = 1; }; f("Symbol"); ${GUARDED_WRITE}`,
    runnerOptions(),
    undefined,
    (source) => runInNewContext(source, {}),
  );
}, 240_000);

// A static `this.x` hands the global object to an accessor it inherits. A member access on the Script global object
// aborts on this path (`builtins:findOwn`), so the accessor never runs with it as receiver.
it("aborts where an inherited accessor would receive the Script's this", async () => {
  await abortsAtRunTime(
    `var k = "Sym" + "bol";
    Object.defineProperty(Object.prototype, "x", { get: function () { this[k] = 1; return 0; }, configurable: true });
    this.x; ${GUARDED_WRITE}`,
    runnerOptions(),
    undefined,
    (source) => runInNewContext(source, {}),
  );
}, 240_000);
