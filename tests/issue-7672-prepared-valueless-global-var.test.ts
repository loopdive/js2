// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7672) A script-level `var X;` of a global the realm holds makes no binding: the name keeps the built-in. Another
// declaration or a write of the name keeps the rules it had: a value as node's or a refusal, never the old object.
import { afterEach, describe, expect, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

describe("#7672 — a valueless var of an existing global", () => {
  it.each([
    [
      "the namespaces and constructors stay in place",
      `var Math, JSON; var Object; var Function; var String, Number, Boolean; var Error, Map, Date; var Uint8Array;
       var g = function () { return Math.exp(0) + Math.abs(-2); };
       var out = g() + typeof Object.create(null) + (g instanceof Function) + String(12) + Number("7") + Boolean("") +
         new Error("m").message + JSON.stringify([1]) + new Map().size + new Date(0).getTime() + new Uint8Array(3).length;`,
    ],
    [
      "a block, a loop head and a list",
      `var a = 1, b = 2; for (var Math, i = 0; i < 1; i++) { var Date; } var Math, Math;
       var out = a + b + typeof Math + typeof Date;`,
    ],
    [
      "the property of the global object",
      `var Math; var globalThis; var c = 0; for (var k in this) if (k === "Math") c++;
       var out = c + String("Math" in this) + typeof globalThis + (globalThis === this);`,
    ],
    ["strict code", `"use strict"; var Math; var out = "" + Math.abs(-1);`],
    [
      "`undefined`, read at the top level and in a function",
      `var undefined; function f(x) { return x === undefined; }
       var out = "" + undefined + f() + f(1) + typeof undefined + ("undefined" in this);`,
    ],
    ["a var inside a function is a local", `function f() { var Math; return typeof Math; } var out = f();`],
    ["a member written on the built-in", `var Math; Math.foo = 3; var out = "" + Math.foo;`],
    [
      "a name the program writes holds what it writes",
      `var parseInt; parseInt = function () { return 5; }; var isNaN; [isNaN] = [3];
       var isFinite; for (isFinite in { a: 1 });
       var out = parseInt("1") + isNaN + isFinite;`,
    ],
    [
      "a name a loop head or a pattern declares too",
      `var parseInt; for (var parseInt of [1, 2]) {} var isNaN; for (var isNaN in { a: 1 }) {}
       var escape; var { escape } = { escape: 4 }; var out = parseInt + isNaN + escape;`,
    ],
  ])("%s", (_, source) => agrees(source), SLOW);

  // #8896 gap: a script that declares one of these names again without a value is not compiled where it uses the name.
  it.fails.each([
    `var isNaN; var out = isNaN(NaN);`,
    `var isFinite; var out = isFinite(1);`,
    `if (false) { var parseInt; } var out = parseInt("7");`,
    `var parseFloat; var out = parseFloat("1.5x");`,
    `var escape; var out = escape("a b");`,
    `var Array; Array.prototype.q = 1; var out = "" + [].q;`,
  ])("%s", agrees, SLOW);

  // node's own realm answers `undefined` (a `vm` context answers for its sandbox object instead): the global object
  // inherits the name, so the `var` creates a property.
  it(
    "a var of an inherited name is a new property",
    () => agreesWithNode("var toString; var out = typeof toString;", true, runnerOptions(), () => "undefined"),
    SLOW,
  );

  it.each([
    "var Math = 5;",
    "var Math = Math;",
    "if (!Math) { var Math = 5; }",
    "for (var Math of [1]) {}",
    "for (var Math in { a: 1 }) {}",
    "for (Math of [1]) {}",
    "var { Math } = { Math: 4 };",
    "({ Math } = { Math: 4 });",
    "Math = 4;",
    "Math++;",
  ])(
    "refuses by name beside %s",
    async (other) =>
      expect(await refusal(`var Math; var out = typeof Math; ${other}`, runnerOptions())).toContain(
        "script var 'Math' binds the global's existing Math",
      ),
    SLOW,
  );

  it.each([
    "globalThis.Math = 1;",
    "this.Math = 1;",
    "delete globalThis.Math;",
    'delete this["Math"];',
    'var g = this; g["Ma" + "th"] = 1;',
    'Object.defineProperty(this, "Math", { value: 1 });',
  ])(
    "never answers the old object after %s",
    async (write) => {
      const result = await compile(`var Math; ${write} if (typeof Math === "object") throw 1;`, runnerOptions());
      if (!result.success) return;
      const { instance } = instantiatePreparedArtifact(result);
      expect(() => (instance.exports.__module_init as () => void)()).toThrow(WebAssembly.RuntimeError);
    },
    SLOW,
  );

  it.each(["var Math 1;", "var Math Array;", "var Math.x;", "var NaN {};"])(
    "keeps the syntax error of %s",
    async (source) => expect((await compile(source, runnerOptions())).success).toBe(false),
    SLOW,
  );

  it(
    "a module's var is its own variable and starts at undefined",
    async () => {
      const module = { ...runnerOptions(), scriptGoal: false, inferModuleStrictArguments: true };
      const result = await compile(`var parseInt; if (typeof parseInt !== "undefined") throw 1;`, module);
      expect(result.success, result.errors[0]?.message).toBe(true);
      const { instance } = instantiatePreparedArtifact(result);
      (instance.exports.__module_init as () => void)();
      expect(await refusal("var Math; var out = typeof Math;", module)).toContain(
        "script var 'Math' binds the global's existing Math",
      );
    },
    SLOW,
  );
});
