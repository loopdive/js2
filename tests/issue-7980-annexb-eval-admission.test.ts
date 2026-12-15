// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #7980: literal dynamic-code admission on the Prepared path. A `Function` or `eval` site that runs before any code
// reads the realm's built-in even where later code may write the global object; a global eval that publishes Annex B
// block functions may hold a `catch` and stores that stay in the text's own bindings.
import { constants, runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { literalDynamicCodeTexts } from "../src/ir/literal-dynamic-code.js";
import { preparedScriptRefusal, runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

const agrees = async (source: string) => {
  expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
  expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
};

describe("#7980 literal dynamic-code admission", () => {
  it.each([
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
  ])("runs %s as node does", (_label, source) => agrees(source), 30000);

  it.each([
    [
      "a Function site after code has run",
      'var n = 0; var glob = Function("return this;")(); function put(o, k, v) { o[k] = v; } put(glob, "x", 1);',
      "the global Function is not pristine",
    ],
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
  ])(
    "refuses %s before lowering",
    async (_label, source, reason) => {
      expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
      expect(await preparedScriptRefusal(source, "test.js", TEST262_SCRIPT)).toContain(reason);
    },
    30000,
  );

  it("keeps a var that initializes a catch parameter of its name outside global declaration lowering", () => {
    const source = 'eval("try { throw 5; } catch (f) { var f = 2; }"); if (f !== undefined) throw 1;';
    expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
    expect(literalDynamicCodeTexts("test.js", source, true)).toEqual([]);
  });
});
