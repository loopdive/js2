// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8299 — B.3.5: a `var` in the block of `catch (x)` that declares `x` binds the function's or the script's var, but
// its initializer (or loop head) assigns the catch parameter. Every case runs under Node first.
import { constants, runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { requiredPreparedAbortBodies } from "../src/test262/test262-prepared-entry.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import {
  preparedScriptOptions,
  preparedScriptRefusal,
  runPreparedScript,
  TEST262_SCRIPT,
} from "./helpers/prepared-script-run.js";

it.each([
  'foo = "prior"; try { throw 1 } catch (foo) { var foo = "init"; if (foo !== "init") throw 1; } if (foo !== "prior") throw 2;',
  'function read() { return foo } try { throw 1 } catch (foo) { var foo = "init"; } if (read() !== undefined) throw 1;',
  'try { throw "e" } catch (k) { for (var k in { p: 0 }) {} if (k !== "p") throw 1; } if (k !== undefined) throw 2;',
  'var k = "a"; try { throw "e" } catch (k) { for (var k in { p: 0 }) {} if (k !== "p") throw 1; } if (k !== "a") throw 2;',
  'try { throw "e" } catch (k) { for (var k of [2]) {} if (k !== 2) throw 1; } if (k !== undefined) throw 2;',
  "try { throw 0 } catch (i) { for (var i = 5; i < 7; i++) {} if (i !== 7) throw 1; } if (i !== undefined) throw 2;",
  "try { throw 5 } catch (x) { try { throw 6 } catch (y) { var x = 1, z = 2; } if (x !== 1) throw 1; } if (x !== undefined || z !== 2) throw 2;",
  "try { throw 5 } catch (x) { var x; if (x !== 5) throw 1; } if (x !== undefined) throw 2;",
  "try { throw 5 } catch (x) { var x = 2, [y] = [3]; if (x !== 2 || y !== 3) throw 1; } if (x !== undefined || y !== 3) throw 2;",
  '(function () { var a; try { throw 1 } catch (k) { for (var k in { p: 1 }) { a = k; } if (k !== "p") throw 1; } if (k !== undefined || a !== "p") throw 2; })();',
  '(function () { try { throw 1 } catch (k) { for (var k = "init" in {}) {} if (k !== "init") throw 1; } if (k !== undefined) throw 2; })();',
  '(function () { foo = "x"; try { throw 1 } catch (foo) { var foo = "init"; if (foo !== "init") throw 1; } if (foo !== "x") throw 2; })();',
  "(function () { var n = 0; for (var i = 0; i < 3; i++) { try { throw i } catch (x) { var x = x + 10; n += x; } } if (n !== 33 || x !== undefined) throw 1; })();",
  "(function (x) { try { throw 5 } catch (x) { var x = 9; if (x !== 9) throw 1; } if (x !== 3) throw 2; })(3);",
])(
  "assigns the catch parameter from the redeclaring var: %s",
  async (source) => {
    expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
    expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
  },
  90000,
);

it.each([
  'foo = "prior"; try { throw 1 } catch (foo) { var foo = "init"; } if (foo === "prior") throw 1;',
  '(function () { foo = "x"; try { throw 1 } catch (foo) { var foo = "init"; } if (foo === "x") throw 1; })();',
])(
  "does not satisfy an inverted assertion: %s",
  async (source) => {
    expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).toThrow();
    expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("threw");
  },
  90000,
);

it("refuses a pattern declarator that would write the script var instead of the parameter", async () => {
  const source = "try { throw 5 } catch (x) { var [x] = [7]; if (x !== 7) throw 1; } if (x !== undefined) throw 2;";
  expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
  expect(await preparedScriptRefusal(source, "test.js", TEST262_SCRIPT)).toContain("nested var declaration");
}, 90000);

it.each(["var arguments = 2;", "var arguments;"])(
  "keeps refusing a function's `var arguments` under `catch (arguments)`: %s",
  async (declaration) => {
    const source = `var r = (function () { try { throw 1 } catch (arguments) { ${declaration} } return typeof arguments; })(); if (r !== "object") throw 1;`;
    expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
    const result = await compileAfterRpc(source, preparedScriptOptions("test.js", TEST262_SCRIPT));
    expect(requiredPreparedAbortBodies(result)!.map((row) => row.detail)).toEqual([
      expect.stringMatching(/^ir\/from-ast: redeclaration of 'arguments' in <module-init>__closure_\d+$/),
    ]);
  },
  90000,
);
