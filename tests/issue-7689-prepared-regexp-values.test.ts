// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7689 — on the Prepared path a RegExp literal is the realm's RegExp object, an ordinary dynamic value, so it is built
// wherever it stands: an argument, a property or assignment right-hand side, a return value, a `?:` arm, an array
// element, an object-literal value, a closure capture. Each evaluation creates its own object, with its own
// `lastIndex`. A literal the in-module engine does not compile is still refused by name.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, refusal } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 180_000;

it.each([
  [
    "as an argument, a property and assignment value, a `?:` arm, an element and a captured local",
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
function cap() { var re = /h/; return function (s) { return re.test(s); }; }
var h = cap();
var out = "" + hasA(/a/, "xa") + hasA(/a/, "x") + p.isKw("if") + p.isKw("for") + o.re.test("abc") + c.test("c") +
  c.test("d") + arr[1].test("f") + arr[0].test("f") + lit.re.test("g") + h("h") + h("x");`,
  ],
  [
    "returned: a new object per evaluation with its own lastIndex; compared with null; typeof",
    `function mk() { return /a/g; }
var r1 = mk(), r2 = mk();
var out = String(r1 === r2) + "," + String(r1 === r1);
out += "," + r1.test("aa") + r1.lastIndex + "," + r2.lastIndex;
out += "," + r1.test("aa") + r1.lastIndex + "," + r2.test("aa") + r2.lastIndex;
var re = /z/;
out += "," + (re === null) + (re !== null) + typeof re + typeof /y/;`,
  ],
])("a RegExp literal %s agrees with node", async (_, body) => agreesWithNode(body), SLOW);

it("refuses by name a literal the in-module engine does not compile, as an argument", async () => {
  expect(await refusal("function f(r) { return r; } f(/a{1000000}/);")).toContain(
    "ir/from-ast: RegExp literal has no provider (<module-init>)",
  );
});
