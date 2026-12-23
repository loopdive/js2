// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7672) A script-level `var X;` of a global the realm holds declares nothing: the name keeps the built-in.
import { afterEach, describe, expect, it, vi } from "vitest";
import { blankValuelessGlobalVars } from "../src/test262/prepared-valueless-global-vars.js";
import { ts } from "../src/ts-api.js";
import type { CompileTargetProfile } from "../src/target-profile.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;
const profile = { backend: "wasmgc", target: "standalone" } as CompileTargetProfile;
const mask = (text: string, options = {}) => {
  const source = ts.createSourceFile("a.js", text, ts.ScriptTarget.Latest, true);
  return blankValuelessGlobalVars({ "a.js": text }, [source], profile, options)["a.js"];
};

describe("#7672 — a valueless var of an existing global", () => {
  it(
    "leaves the namespace, the constructors and the global functions in place",
    () =>
      agreesWithNode(
        `var Math; var Object, Array; var Function; var String; var Number; var Boolean; var Error; var isNaN, isFinite;
         var parseInt, parseFloat;
         var g = function () { return Math.exp(0) + Math.abs(-2); };
         var out = g() + typeof Object.create(null) + Array.isArray([]) + (g instanceof Function) + String(12) +
           Number("7") + Boolean("") + new Error("m").message + isNaN(NaN) + isFinite(1) + parseInt("12px") +
           parseFloat("1.5x");`,
        true,
        runnerOptions(),
        freshRealmOut,
      ),
    SLOW,
  );

  it(
    "in a list, a loop head and a branch that never runs",
    () =>
      agreesWithNode(
        `var a = 1, isNaN, b = 2; for (var Math, i = 0; i < 1; i++) { var Date; } if (false) { var parseInt; }
         var out = a + b + isNaN(NaN) + typeof Math + typeof Date + parseInt("7");`,
        true,
        runnerOptions(),
        freshRealmOut,
      ),
    SLOW,
  );

  it(
    "an initializer still replaces the built-in, also after a valueless var of the name",
    () =>
      agreesWithNode(
        `var Math = { abs: function () { return 5; } }; var parseInt; var parseInt = function () { return 6; };
         var out = "" + Math.abs(-1) + parseInt("1");`,
        true,
        runnerOptions(),
        freshRealmOut,
      ),
    SLOW,
  );

  it(
    "a name the program assigns keeps the value it assigns",
    () =>
      agreesWithNode(
        `var parseInt; parseInt = function () { return 5; }; var isNaN; [isNaN] = [3];
         var isFinite; for (isFinite in { a: 1 }); var out = parseInt("1") + isNaN + isFinite;`,
        true,
        runnerOptions(),
        freshRealmOut,
      ),
    SLOW,
  );

  it("blanks the declarators at their positions", () => {
    expect(mask("var Math;f")).toBe(";        f");
    expect(mask("var Math, x = 1, Array, y")).toBe("var       x = 1,        y");
    expect(mask("var a = b, Math\n(c)")).toBe("var a = b;     \n(c)");
    expect(mask("if (a) var x, Math; else b")).toBe("if (a) var x;       else b");
    expect(mask("a = b\nvar Math; (c)()")).toBe("a = b\n;         (c)()");
    expect(mask("l: var Math; do var Math; while (0)")).toBe("l: ;         do ;         while (0)");
    expect(mask('var Math; "use strict"')).toBe(';         "use strict"');
    expect(mask("for (var i = 0, Math;;) {}")).toBe("for (var i = 0      ;;) {}");
  });

  it.each([
    "let Math; var Math;",
    "function Math() {} var Math;",
    "try {} catch (isNaN) { var isNaN; }",
    "for (var Math in o);",
    "function f() { var Math; }",
    "class C { static { var Math; } }",
    "(class { static { var Math; } });",
    "namespace N { var Math; }",
    "var parseInt; parseInt = 1;",
    "var parseInt; function f() { parseInt++; }",
    "var parseInt; [parseInt] = [1];",
    "var parseInt; for (parseInt in {});",
    "var eval;",
    "var self, print, toString;",
    "var Math; export {};",
  ])("keeps %s", (text) => expect(mask(text)).toBe(text));

  it("keeps a module's own var", () => {
    expect(mask("var Math;", { inferModuleStrictArguments: true })).toBe("var Math;");
  });
});
