// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { constants, runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

import { literalDynamicCodeTexts } from "../src/ir/eval/literal-dynamic-code.js";

it.each([
  "try{throw 5}catch(f){{function f(){return 9}}if(f!==5)throw 1;}if(f()!==9)throw 2;",
  "try{throw 5}catch(f){try{throw 7}catch(f){{function f(){return 9}}if(f!==7)throw 1;}if(f!==5)throw 2;}if(f()!==9)throw 3;",
  'try{throw 5}catch(f){if(false)function f(){} if(f!==5)throw 1;}if(typeof f!=="undefined")throw 2;',
  "function read(){return f}try{throw 5}catch(f){{function f(){return 9}}if(f!==5)throw 1;}if(read()()!==9)throw 2;",
  'try{throw {f:5}}catch({f}){{function f(){return 9}}if(f!==5)throw 1;}if(typeof f!=="undefined")throw 2;',
  'eval("try{throw 5}catch(f){{function f(){return 9}}if(f!==5)throw 1;}if(f()!==9)throw 2;")',
])(
  "keeps ordinary reads separate from the Annex B copy for %s",
  async (body) => {
    const source = "(function(){" + body + "})();";
    expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
    expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
  },
  90000,
);

it("does not satisfy an incorrect catch assertion", async () => {
  const source = "(function(){try{throw 5}catch(f){{function f(){return 9}}if(f===5)throw 1;}})();";
  expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).toThrow();
  expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("threw");
}, 90000);

it.each(["delete f;", "f.caller;", "arguments;", "this;", "eval('x');", "var v;", "x=1;"])(
  "rejects unsafe activation access %s",
  (tail) => {
    const text = "try{throw 5}catch(f){{function f(){return 9}}}f();" + tail;
    const source = "(function(){eval(" + JSON.stringify(text) + ")})();";
    expect(literalDynamicCodeTexts("test.js", source, true)).toEqual([]);
  },
);
