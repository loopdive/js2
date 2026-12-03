// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7689 — on the Prepared path a RegExp literal is the realm's RegExp object, an ordinary dynamic value, so it is built
// wherever it stands: an argument, a property or assignment right-hand side, a return value, a `?:` arm, a `&&` / `||`
// operand, an array element, an object-literal value, a closure capture. Each evaluation creates its own object, with
// its own `lastIndex`. A literal the in-module engine does not compile is still refused by name.
import { afterEach, expect, it, vi } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  ENGINE_REFUSED_REGEXP,
  refusal,
  runPrepared,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 180_000;

it.each([
  [
    "as an argument, a property and assignment value, a `?:` arm, a `&&` / `||` operand, an element and a capture",
    `function hasA(re, s) { return re.test(s); }
function P() { this.keywords = /^(?:if|else)$/; }
P.prototype.isKw = function (w) { return this.keywords.test(w); };
var p = new P();
var o = {};
o.re = /b/;
var flag = 1;
var c = flag ? /c/ : /d/;
var arr = [/e/, /f/];
var lit = { re: /g/ };
function cap(re) { return function (s) { return re.test(s); }; }
var h = cap(/h/);
var v;
v = /i/;
var and = flag && /j/;
var or = null || /k/;
var out = "" + hasA(/a/, "xa") + hasA(/a/, "x") + p.isKw("if") + p.isKw("for") + o.re.test("abc") + c.test("c") +
  c.test("d") + arr[1].test("f") + arr[0].test("f") + lit.re.test("g") + h("h") + h("x") + v.test("i") +
  and.test("j") + or.test("k") + or.test("j");`,
  ],
  [
    "returned: a new object per evaluation with its own lastIndex; compared with null; typeof",
    `function mk() { return /a/g; }
var r1 = mk(), r2 = mk();
var out = String(r1 === r2) + "," + String(r1 === r1);
out += "," + r1.test("aa") + r1.lastIndex + "," + r2.lastIndex;
out += "," + r1.test("aa") + r1.lastIndex + "," + r2.test("aa") + r2.lastIndex;
var re;
re = /z/;
out += "," + (re === null) + (re !== null) + typeof re + typeof /y/;`,
  ],
])("a RegExp literal %s agrees with node", async (_, body) => agreesWithNode(body), SLOW);

// The realm's RegExp.prototype has no `source` or ToPrimitive yet: its `unavailable` row traps, unnamed.
it.each([
  ['"" + /a/', 'var s = "" + /a/;'],
  ["/a/.source", "var s = /a/.source;"],
])("%s builds and traps in the realm's unavailable row", async (_, source) => abortsAtRunTime(source), SLOW);

// The middle end inlines `k` into the top level and so copies its `create-regexp` call: the literal table must
// survive a copied occurrence (#7722 threw "stale constructor occurrences" here until its validator repair).
it.each([["function k() { return /a/; } k();"], ["function k(){ return [/a/]; } var x = k();"]])(
  "%s compiles and returns",
  async (source) => expect(await runPrepared(source)).toBe("returned"),
  SLOW,
);

it("refuses by name a literal the in-module engine does not compile, as an argument", async () => {
  expect(await refusal(`function f(r) { return r; } f(${ENGINE_REFUSED_REGEXP});`)).toContain(
    "ir/from-ast: RegExp literal has no provider (<module-init>)",
  );
});
