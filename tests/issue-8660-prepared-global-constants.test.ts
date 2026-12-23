// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8660 — `NaN`, `Infinity` and `undefined` as bindings on the Prepared path. Each is a property of the global object
// that is neither writable nor configurable (§19.1), so a write fails (strict code throws, §6.2.5.6 step 3.c), `delete`
// is false (§13.5.1.2), and a Script's `var` of the name declares nothing (§9.1.1.4.17).
import { afterEach, expect, it, vi } from "vitest";
import { firstConstBindingWrite } from "../src/ir/bindings/const-binding-writes.js";
import { isGlobalConstantVar } from "../src/ir/modules/module-init-vars.js";
import { ts } from "../src/ts-api.js";
import { agreesWithNode, freshRealmOut, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

const agrees = (name: string, source: string) =>
  it(name, async () => agreesWithNode(source, true, runnerOptions(), freshRealmOut), SLOW);

agrees(
  "a sloppy write evaluates its value and stores nothing",
  `var log = "";
function f() { log += "f"; return 3; }
var r = (NaN = f());
Infinity = 5; undefined = "u";
function g() { return function () { NaN = 5; undefined = 6; return NaN + "" + undefined; }; }
var u = [];
u[0] = (NaN += 1); u[1] = (Infinity -= 1); u[2] = NaN++; u[3] = --Infinity; u[4] = (undefined += "x");
for (NaN in { a: 1, b: 2 }) log += "x";
[NaN, Infinity] = [1, 2];
var out = [log, r, NaN, Infinity, typeof undefined, g()(), u[0], u[1], u[2], u[3], u[4]].join();`,
);

agrees(
  "a strict write throws a TypeError after its value",
  `var out = "";
function t(g) { try { g(); out += "no;"; } catch (e) { out += (e instanceof TypeError) + e.message.slice(0, 48) + ";"; } }
t(function () { "use strict"; NaN = (out += "v", 12); });
t(function () { "use strict"; undefined = 1; });
t(function () { "use strict"; Infinity += 1; });
t(function () { "use strict"; NaN++; });
t(function () { NaN = 12; });
out += delete NaN; out += delete Infinity; out += delete undefined;`,
);

agrees(
  "a Script var of the name declares nothing, at the top level and in a nested statement",
  `var log = "", a = 1, NaN = a + 5, c = a + 1;
var Infinity = (log += "i", 9);
var undefined = 1;
if (a) { var undefined = 3; }
for (var NaN = 0, i = 0; i < 2; i++) log += NaN;
for (var undefined of [1, 2]) log += "o";
var x;
var u = { NaN };
function same(v) { return v === undefined; }
var out = [log, a, NaN, c, Infinity, typeof undefined, x === undefined, same(), same(1), u.NaN].join();`,
);

agrees(
  "a var undefined that gives the name no type leaves every read the global's",
  `var undefined;
function f() { return undefined; }
var u = { undefined: undefined }, x = f();
var out = [String(f()), x === undefined, typeof x, typeof u.undefined].join();`,
);

it(
  "refuses a function that returns an undefined a var types as a number",
  async () =>
    expect(
      await refusal("var undefined = 4; function f() { return undefined; } var out = String(f());", runnerOptions()),
    ).toContain("undefined"),
  SLOW,
);

agrees(
  "a strict Script's initializer throws",
  `"use strict";
var out = "a";
try { var NaN = 1; out += "no"; } catch (e) { out += e.name; }
out += NaN;`,
);

agrees(
  "an inner binding of the name is an ordinary one",
  `var out = "";
function f() { { var NaN = 1; } NaN = NaN + 1; { NaN++; } return NaN; }
function g(undefined) { undefined = undefined + 1; return undefined; }
{ let NaN = 1; NaN = 2; out += NaN; }
try { throw 5; } catch (undefined) { undefined = 6; out += undefined; }
switch (1) { case 1: let Infinity = 2; Infinity++; out += Infinity; }
out += f() + "," + g(2) + "," + NaN + Infinity + undefined;`,
);

it("a var of a class static block hides an outer const of its name", () => {
  const write = (text: string) =>
    firstConstBindingWrite(ts.createSourceFile("t.js", text, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS))?.text;
  expect(write("const x = 1; class C { static { { var x = 2; } x = 3; } }")).toBeUndefined();
  expect(write("const x = 1; class C { static { x = 3; } }")).toBe("x");
});

it("only a Script's var of the name declares nothing", () => {
  const constantVar = (text: string): boolean => {
    let found = false;
    const visit = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node)) found ||= isGlobalConstantVar(node);
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile("t.js", text, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS));
    return found;
  };
  expect(constantVar("var NaN;")).toBe(true);
  expect(constantVar("{ var undefined = 1; }")).toBe(true);
  expect(constantVar("var NaN; export {};")).toBe(false);
  expect(constantVar("{ var NaN; } export {};")).toBe(false);
  expect(constantVar("function f() { { var NaN; } }")).toBe(false);
  expect(constantVar("class C { static { { var NaN; } } }")).toBe(false);
  expect(constantVar("{ let NaN; }")).toBe(false);
  expect(constantVar("var isNaN;")).toBe(false);
});
