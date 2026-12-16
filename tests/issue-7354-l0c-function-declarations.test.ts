// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7354 L0c — function declarations inside functions on the Prepared path. They aborted the function
// (`nested func must have a return type annotation`, `nested func params must be Identifier-named with annotations`):
// the ordinary pipeline lifts an annotated declaration for direct calls only. On the Prepared lane each is hoisted
// (§10.2.11 step 36): its name is a cell of the dynamic value bound at function entry, the declarations are created as
// function values in source order, and the `var`s they capture are hoisted with them, so a call before the
// declaration, recursion, mutual recursion and redeclaration behave as in JavaScript.
import { describe, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions());

describe("#7354 L0c — function declarations inside functions", () => {
  it("calls a declaration before and after it, with its parameters and captures", async () => {
    await agrees(
      'function t(p) { var r = g(2); function g(a) { return a * 3 + p; } var s = g(1); return r + "," + s; }\n' +
        'function u() { var a = k(); var x = 3; function k() { return x; } return String(a) + k(); }\nvar out = t(1) + "|" + u();',
    );
  });

  it("recurses, mutually too, and returns a declaration as a value", async () => {
    await agrees(
      "function t(n) { function fact(k) { return k <= 1 ? 1 : k * fact(k - 1); }\n" +
        "  function even(k) { return k === 0 ? true : odd(k - 1); } function odd(k) { return k === 0 ? false : even(k - 1); }\n" +
        '  return fact(n) + "," + even(n) + "," + odd(n); }\nfunction mk() { function g(a) { return a + "!"; } return g; }\n' +
        'var out = t(5) + "|" + t(4) + "|" + mk()("x") + mk().name + mk().length;',
    );
  });

  it("lets a later declaration, a var and an assignment rebind the name", async () => {
    await agrees(
      "function t() { function g() { return 1; } function g() { return 2; } var a = g();\n" +
        "  var b = typeof h; var h = 123; function h() {} g = function () { return 3; }; return a + typeof h + h + b + g(); }\nvar out = t();",
    );
  });

  it("writes the enclosing function's variables from the declaration", async () => {
    await agrees(
      'function t() { var n = 0; var s = "p"; function add(k) { n += k; s = s + k; } add(2); add(3); return n + s; }\nvar out = t();',
    );
  });

  // A `let`/`const` is never hoisted with the functions (its TDZ would be lost: node throws a ReferenceError where an
  // `undefined` cell would answer), and a block `let` never writes a hoisted `var` of the same name.
  it.each([
    [
      "a declaration reading a let before its binding",
      "function t(){ function g(){ return typeof x; } var r='none'; try { r = g(); } catch(e){ r='tdz'; } let x = 1; return r; }\nvar out = t();",
    ],
    [
      "a declaration writing a let before its binding",
      "function t(){ function g(){ x = 5; } var r='no'; try { g(); } catch(e){ r='tdz'; } let x; return r; }\nvar out = t();",
    ],
    [
      "a block let shadowing a hoisted var",
      "function t(){ var x='v'; if (true) { let x='a'; } function g(){ return x; } return g(); }\nvar out = t();",
    ],
  ])("ends at the run-time abort for %s, never a wrong value", async (_label, source) => {
    await abortsAtRunTime(source, runnerOptions());
  });

  it.each([
    [
      "initializes the parameter binding before the first statement",
      "function t(g) { function capture() { return g; } return capture()(); function g() { return 1; } function g() { return 2; } }\nvar out = String(t(9));",
    ],
    [
      "shares the initialized binding with mapped arguments",
      "function t(g) { var same = g === arguments[0]; arguments[0] = 5; return same && g === 5; function g() {} }\nvar out = String(t(9));",
    ],
    [
      "retains the incoming value in strict arguments",
      'function t(g) { "use strict"; return arguments[0] === 9 && typeof g === "function"; function g() {} }\nvar out = String(t(9));',
    ],
  ])("%s", async (_label, source) => {
    await agrees(source);
  });
});
