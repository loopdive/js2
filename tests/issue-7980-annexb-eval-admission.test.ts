// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #7980: literal dynamic-code admission on the Prepared path. A `Function` or `eval` site that runs before any code
// reads the realm's built-in even where later code may write the global object; a global eval that publishes Annex B
// block functions may hold a `catch` and stores that stay in the text's own bindings.
import { constants, runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { literalDynamicCodeTexts } from "../src/ir/eval/literal-dynamic-code.js";
import { abortsAtRunTime, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { preparedScriptRefusal, runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

const agrees = async (source: string) => {
  expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
  expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
};

describe("#7980 literal dynamic-code admission", () => {
  it.each([
    [
      "a primitive initializer before a Function site",
      'var n = 0; var glob = Function("return this;")(); function put(o, k, v) { o[k] = v; } put(glob, "x", 1); if (glob.x !== 1) throw 1;',
    ],
    [
      "fresh functions and their prototype before a try block",
      'function log() {} var holder = { global: globalThis, f: logFn }; function logFn() {} logFn.check = function(){}; logFn.prototype.toString = log; try { var g = Function("return this;")(); } catch(e) { throw e; } function put(o, k, v){o[k] = v;} put({}, "x", 1); if (g !== this) throw 1;',
    ],

    [
      "a Function site before any code, beside a computed store",
      'var glob = Function("return this;")(); function put(o, k, v) { o[k] = v; } put({}, "x", 1);' +
        "if (glob !== this) throw 1;",
    ],
    [
      "an eval site before any code, beside an escaping sloppy this",
      'eval("1"); function f() { var t = this; } var h = f;',
    ],
    [
      "a block function in a catch whose simple parameter shares its name",
      'eval("try { throw null; } catch (f) {{ function f() { return 1; } } if (f !== null) throw 1; }");' +
        "if (f() !== 1) throw 2;",
    ],
    [
      "a store to the catch parameter",
      'eval("try { throw 5; } catch (f) {{ function f() { return 1; } } f = 7; if (f !== 7) throw 1; }");' +
        "if (f() !== 1) throw 2;",
    ],
    [
      "a store to the block's own binding and to a script var",
      'var x; eval("{ function f() { f = 3; x = f; return 1; } }");' +
        'if (f() !== 1 || x !== 3 || typeof f !== "function") throw 2;',
    ],
    [
      "a store to the implicit block of an if clause's function",
      'var x; eval("if (true) function f() { f = 3; x = f; return 1; }");' +
        'if (f() !== 1 || x !== 3 || typeof f !== "function") throw 2;',
    ],
    [
      "a Function site after a directive prologue",
      '"use strict"; var glob = Function("return this;")(); function put(o, k, v) { o[k] = v; } put({}, "x", 1);' +
        "if (glob === undefined) throw 1;",
    ],
    ...(["eval", "(0, eval)"] as const).flatMap((callee) => [
      [
        `${callee}: a store to a block function before its declaration`,
        `${callee}("{ f = 7; function f() { return 1; } }"); if (f !== 7) throw 1;`,
      ],
      [
        `${callee}: a store to a case block's function before its declaration`,
        `${callee}("switch (1) { case 1: f = 7; function f() { return 1; } }"); if (f !== 7) throw 1;`,
      ],
      [
        `${callee}: a store between two declarations of one block function`,
        `${callee}("{ function f() { return 1; } f = 7; function f() { return 2; } }"); if (f !== 7) throw 1;`,
      ],
    ]),
  ])("runs %s as node does", (_label, source) => agrees(source), 30000);

  // A site after code that may replace `Function` asks the global object when it runs.
  const SITE =
    'var glob = Function("return this;")(); function put(o, k, v) { o[k] = v; } put(glob, "x", 1); if (x !== 1) throw 1;';
  it.each([
    ["a store by a computed key", "function f(){} f[change()] = 1; function change(){return 'key';} "],
    ["an object with a computed key", "var y = { [change()]: 1 }; function change(){return 'key';} "],
    ["a call", "function change(){} var n = change(); "],
  ])("runs a Function site after %s as node does", (_label, setup) => agrees(setup + SITE), 30000);

  it("runs a Function site after a write of Function through a var as node does", async () => {
    const write = "function f(){} var f = globalThis; f.Function = function(){}; ";
    await agrees(`${write}if (Function("return this;") !== undefined) throw 1;`);
  }, 30000);

  it.each([
    ["a function's `prototype`", "function f(){} f.prototype = globalThis; f.prototype.Function = function(){}; "],
    [
      "a setter on a function's prototype",
      "function f(){} f.__proto__ = {set x(v){globalThis.Function=v;}}; f.x = String; ",
    ],
  ])(
    "stops at a write of Function through %s",
    async (_label, setup) => {
      await abortsAtRunTime(setup + 'Function("return this;");', runnerOptions(), undefined, (source) =>
        runInNewContext(source, constants.DONT_CONTEXTIFY),
      );
    },
    30000,
  );

  it.each([
    [
      "a store to the published binding",
      'eval("{ function f() { return 1; } } f = 7;"); if (f !== 7) throw 2;',
      "unmodelled binding",
    ],
    [
      "a store past an if clause's implicit block",
      'eval("if (true) function f() { return 1; } f = 4;"); if (f !== 4) throw 2;',
      "unmodelled binding",
    ],
    [
      // B.3.5: `var f` would be an early error beside a pattern parameter, so f is not hoisted; a publishing eval
      // has no rule for a block function that stays lexical.
      "a block function a destructuring catch parameter keeps lexical, in a publishing eval",
      'eval("{ function g() {} } try { throw {}; } catch ({ f }) {{ function f() { return 1; } }}");' +
        'if (typeof f !== "undefined") throw 1;',
      "eval statement has no eval provider",
    ],
  ])(
    "refuses %s before lowering",
    async (_label, source, reason) => {
      expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
      expect(await preparedScriptRefusal(source, "test.js", TEST262_SCRIPT)).toContain(reason);
    },
    30000,
  );

  it.each([
    ["with an initializer", 'eval("try { throw 5; } catch (f) { var f = 2; }"); if (f !== undefined) throw 1;'],
    ["without one", 'eval("{ function f() {} } try { throw 2; } catch (e) { var e; }"); if (e !== undefined) throw 1;'],
  ])("keeps a var that redeclares a catch parameter, %s, outside global declaration lowering", (_label, source) => {
    expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
    expect(literalDynamicCodeTexts("test.js", source, true)).toEqual([]);
  });
});
