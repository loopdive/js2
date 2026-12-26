// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9193) The declarations of a further Script that the test host runs in the realm of the program (§16.1.7).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { captureNativeStdout } from "../scripts/test262-native-drain.mjs";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { preparedLines, prints, printsAsNode } from "./helpers/prepared-print-agreement.js";

// Of the shape of the harness's own (`scripts/test262-fyi-runtime.js`), whose method falls back to an `eval` (#9532).
const HARNESS_HOST = readFileSync(new URL("../scripts/test262-fyi-runtime.js", import.meta.url), "utf8");
const HOST = `var $262 = { evalScript: function (text) {
  try { return __js2wasm_global_script_eval(text); } catch (e) { if (e instanceof ReferenceError) return eval(text); throw e; }
} };
function error(f) { try { f(); return "none"; } catch (e) { return e.constructor.name; } }
`;

describe("#9193 a further Script", () => {
  it.each<[string, string, string[]]>([
    [
      "its functions are properties of the global object that cannot be deleted",
      `$262.evalScript("function f() { return 1; } function g() { return g.name; } function f() { return 2; }");
       print(f() + g()); print(delete this.f); print(this.propertyIsEnumerable("f")); print(f.toString());`,
      ["2g", "false", "true", "function f() { return 2; }"],
    ],
    [
      "a function takes the place of a configurable property, also of a global object that takes no other",
      `Object.defineProperty(this, "a", { configurable: true, value: 0 });
       Object.preventExtensions(this);
       $262.evalScript("function a() {}"); print(typeof a); print(delete this.a);
       print(error(function () { $262.evalScript("function b() {}"); })); print(typeof b);`,
      ["function", "false", "TypeError", "undefined"],
    ],
    [
      "a function that a property refuses, before any name is bound",
      `Object.defineProperty(this, "a", { value: 0, writable: true });
       Object.defineProperty(this, "b", { get: function () { return 7; }, enumerable: true });
       print(error(function () { $262.evalScript("var x; function c() {} function a() {}"); }));
       print(error(function () { $262.evalScript("var x; function b() {}"); }));
       print(error(function () { x; })); print(typeof c); print(a + b);`,
      ["TypeError", "TypeError", "ReferenceError", "undefined", "7"],
    ],
    [
      "its lexical declarations are bindings of the program",
      `$262.evalScript("let a = 1; const b = a + 1; class C { m() { return b; } }");
       print(delete a); a++; print(a + b + new C().m()); print("a" in this);
       print(error(function () { b = 3; })); print(typeof C);`,
      ["false", "6", "false", "TypeError", "function"],
    ],
    [
      "a lexical name that the program declares",
      `var v; function f() {} let l; const c = 0; class C {} if (true) { function inBlock() {} }
       for (const at of [0, 1, 2, 3, 4, 5, 6])
         print(error(function () {
           if (at === 0) $262.evalScript("var x; let v;");
           if (at === 1) $262.evalScript("var x; let f;");
           if (at === 2) $262.evalScript("var x; const l = 1;");
           if (at === 3) $262.evalScript("var x; class c {}");
           if (at === 4) $262.evalScript("var x; function C() {}");
           if (at === 5) $262.evalScript("var x; let inBlock;");
           if (at === 6) $262.evalScript("let undefined;");
         }));
       print(error(function () { x; }));`,
      [...Array(7).fill("SyntaxError"), "ReferenceError"],
    ],
    [
      "a lexical name that is a property of the global object",
      `Object.defineProperty(this, "a", { configurable: true, value: 5 });
       Object.defineProperty(this, "b", { configurable: false });
       $262.evalScript("let a = 1;"); print(a); print(this.a);
       print(error(function () { $262.evalScript("var x; let b;"); })); print(error(function () { x; }));`,
      ["1", "5", "SyntaxError", "ReferenceError"],
    ],
    [
      "the SyntaxError is the realm's own",
      `var own = SyntaxError; let l; globalThis.SyntaxError = 1;
       try { $262.evalScript("let l;"); } catch (e) { print(e instanceof own); } print("end");`,
      ["true", "end"],
    ],
    [
      "every name is checked before one is made",
      `Object.defineProperty(this, "f", { configurable: true, writable: true, value: 0 }); var g = 1;
       Object.defineProperty(this, "g", { writable: false }); Object.preventExtensions(this);
       print(error(function () { $262.evalScript("function f() {} var x;"); }));
       print(error(function () { $262.evalScript("function f() {} function g() {}"); })); print(typeof f + typeof g);`,
      ["TypeError", "TypeError", "numbernumber"],
    ],
    [
      "a function repeats one of the program",
      `function f() { return 1; } $262.evalScript("function f() { return 2; }"); print(f());`,
      ["2"],
    ],
    [
      "built-ins that the program replaces have no part in it",
      `for (const key of ["isExtensible", "getOwnPropertyDescriptor", "defineProperty"])
         Object[key] = function () { print("replaced"); };
       Object.prototype.get = function () {};
       $262.evalScript("function f() {}"); print(typeof f); $262.evalScript("let z = 3;"); print(z);`,
      ["function", "3"],
    ],
  ])("%s", { timeout: 60_000 }, (_title, source, lines) => prints(HOST + source, lines));

  it.each<[string, string, string[]]>([
    [
      "a `var`",
      `eval("var a;"); $262.evalScript("let a = 1;"); print(a); print(this.a); print(delete this.a);`,
      ["1", "undefined", "true"],
    ],
    [
      "a function",
      `eval("function f() { return 7; }"); $262.evalScript("const f = 2;"); print(f); print(this.f()); print(this.f.name);`,
      ["2", "7", "f"],
    ],
    [
      "a function in a block",
      `eval("if (true) { function f() { return 7; } }"); $262.evalScript("let f = 2;"); print(f); print(this.f());`,
      ["2", "7"],
    ],
    [
      "a function of an indirect eval",
      `(0, eval)("function f() { return 7; }"); $262.evalScript("class f {}"); print(typeof f); print(this.f());`,
      ["function", "7"],
    ],
  ])("hides %s that an eval declared before (#9573)", { timeout: 60_000 }, (_title, source, lines) =>
    prints(HOST + source, lines),
  );

  it(
    "a Script that does not run changes nothing of an eval that stores into the name (#9573)",
    { timeout: 60_000 },
    () =>
      prints(
        `${HOST} eval("function f() {} f = 3; print(f);"); if (false) $262.evalScript("let f = 2;"); print(this.f);`,
        ["3", "3"],
      ),
  );

  // Node makes no `var` of them (B.3.2.3).
  it.each([
    `{ let f = 1; eval("{ function f() {} }"); print(f); } print(typeof f);`,
    `for (let f of [1, 2]) { eval("{ function f() {} }"); print(f); } print(typeof this.f);`,
    `try { throw 1; } catch (f) { { let f = 2; eval("{ function f() {} }"); print(f); } } print(typeof this.f);`,
    `let f = 1; eval("{ function f() {} }"); print(f);`,
  ])("refuses a block function of an eval under a lexical binding: %s (#9573)", { timeout: 60_000 }, async (source) => {
    await expect(preparedLines(source)).rejects.toThrow();
  });

  it("a function that an eval declares in a block hides behind a catch parameter (#9573)", { timeout: 60_000 }, () =>
    printsAsNode(`try { throw 1; } catch (f) { eval("{ function f() { return 3; } }"); print(f); } print(f());`),
  );

  it.each([
    ["code before it names the binding", `print(typeof a); $262.evalScript("let a;");`],
    ["a hoisted function names it", `$262.evalScript("let a;"); function f() { return typeof a; } print(f());`],
    ["it is no statement of the program", `function f() { $262.evalScript("let a = 1;"); } f(); print(a);`],
    ["another Script declares the name", `$262.evalScript("var a;"); print(1); $262.evalScript("let a;");`],
    ["an earlier Script names it", `$262.evalScript("print(typeof a);"); $262.evalScript("let a;");`],
    ["an eval of another text may name it", `var t = ["a"][0]; $262.evalScript("let a;"); print(eval(t));`],
    ["an eval before it gives the name a value", `eval("var a = 5;"); $262.evalScript("let a = 1;"); print(a);`],
    ["an eval after it declares the name", `$262.evalScript("let a = 1;"); eval("var a;"); print(a);`],
    ["a block function has the name of a binding", `let f = 1; $262.evalScript("{ function f() {} }");`],
  ])("ends the program where %s", { timeout: 60_000 }, async (_title, source) => {
    await expect(preparedLines(HOST + source)).rejects.toThrow();
  });

  it(
    "passes over the eval of the harness's own object, not over its other names (#9532)",
    { timeout: 60_000 },
    async () => {
      const run = (name: string) => `$262.evalScript("let ${name} = 1;"); print(${name});`;
      await prints(`${HARNESS_HOST}\n${run("a")}`, ["1"]);
      await expect(preparedLines(`${HARNESS_HOST}\n${run("structuredClone")}`)).rejects.toThrow();
    },
  );

  const strictExports = async (script: string, after = "") => {
    const source = `"use strict"; ${HOST} $262.evalScript(${JSON.stringify(script)}); ${after}`;
    const result = await compileAfterRpc(source, { ...runnerOptions(), ...laneOptions("wasmgc") });
    return instantiatePreparedArtifact(result).instance.exports as { __module_init: () => void };
  };

  it.each([
    [
      "functions that cannot tell the mode",
      "function f(a) { function g() { return a + 1; } return g(); } var h = function () { return f(2); };",
      "[typeof f, f(1), h()]",
      "function,2,3",
    ],
    ["`this` of a function", "function f() { return this === undefined; }", "f()", "false"],
    ["`arguments` of a function", "function f(a) { arguments[0] = 2; return a; }", "f(1)", "2"],
    ["a function in a block", "function f() { { function b() {} } return typeof b; }", "f()", "function"],
    ["the own `caller` of a function", "function f() {}", `f.hasOwnProperty("caller")`, "true"],
    [
      "a class",
      "class C { m() { arguments[0] = 2; return this === undefined; } }",
      "[typeof C, (0, new C().m)(1)]",
      "function,true",
    ],
    ["a refused store", "var o = Object.freeze({ x: 1 }); o.x = 2;", "o.x", "1"],
  ])(
    "runs as sloppy code in a strict program: %s (#9532)",
    { timeout: 60_000 },
    async (_title, script, value, line) => {
      const exports = await strictExports(script, `console.log(\`\${${value}}\`);`);
      exports.__module_init();
      const lines: string[] = [];
      captureNativeStdout(exports, (text: string) => lines.push(text));
      expect(lines).toEqual([line]);
    },
  );

  it.each([
    ["this", "let a = function () { return this; };"],
    ["eval", `function a() { eval("var b"); return b; }`],
  ])("ends a strict program where a function of it uses %s", { timeout: 60_000 }, async (_title, script) => {
    const { __module_init: run } = await strictExports(script);
    expect(run).toThrow();
  });
});

describe("#9193 an object of the realm that takes no new property", () => {
  it.each([
    `Object.preventExtensions(Math); print(Object.isExtensible(Math)); Math.made = 1; print(typeof Math.made);
     Math.sin = 5; print(Math.sin); print(Math.cos(0)); print(delete Math.sin); Math.sin = 1; print("sin" in Math);
     try { Object.defineProperty(Math, "made", { value: 1 }); } catch (e) { print(e.name); }`,
    `Object.preventExtensions(Array.prototype); Array.prototype.made = 1; print([].made);
     Array.prototype.join = function () { return "own"; }; print([1].join()); print(Object.isExtensible(Array.prototype));`,
  ])("%s", { timeout: 60_000 }, (source) => printsAsNode(source));
});
