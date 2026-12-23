// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { constants, runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

import { verifyLiteralDynamicCodeSources } from "../src/ir/eval/literal-dynamic-code.js";
import { ts } from "../src/ts-api.js";

it.each([
  ['eval("function NaN(){}")', "TypeError"],
  ['eval("var untouched; function Infinity(){}")', "TypeError"],
  ['(0,eval)("function untouched(){} function* undefined(){}")', "TypeError"],
  ['eval("function NaN(){} var ;")', "SyntaxError"],
  ['eval("function NaN(){} var x,;")', "SyntaxError"],
])(
  "rejects before installing a global in %s",
  async (call, kind) => {
    const source = `var error;try { ${call} } catch(e) {error=e;}
 if(!(error instanceof ${kind}))throw 1;`;
    expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
    // Node agrees on the error class but may publish earlier declarations.
    // Test262 requires the whole declaration check before any binding is installed.
    const check = source + 'if(Object.getOwnPropertyDescriptor(this,"untouched")!==undefined)throw 2;';
    expect(await runPreparedScript(check, "test.js", TEST262_SCRIPT)).toBe("returned");
  },
  90000,
);

it("does not satisfy an incorrect exception check", async () => {
  const source = 'try {eval("function NaN(){}")}catch(e){if(e instanceof TypeError)throw 1;}';
  expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).toThrow();
  expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("threw");
}, 90000);

it.each([
  'function f(){eval("function NaN(){}")}',
  '"use strict";eval("function NaN(){}")',
  "eval('\"use strict\";function NaN(){}')",
  'eval("var NaN;")',
  'eval("function ordinary(){}")',
  'eval("function NaN(){} var n:number;")',
  'let local; eval("var local;function NaN(){}")',
  'eval("function NaN(){} var x = ;")',
  'eval("function NaN(){} var class;")',
  'eval("function NaN(){}", sideEffect())',
])("does not prove a global declaration TypeError for %s", (source) => {
  const file = ts.createSourceFile("test.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  expect(verifyLiteralDynamicCodeSources([], [file], file, true).typeErrorEvalSites.size).toBe(0);
});

it("limits the proof to standalone activation", () => {
  const file = ts.createSourceFile(
    "test.js",
    'eval("function Infinity(){}")',
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  expect(verifyLiteralDynamicCodeSources([], [file], file, false).typeErrorEvalSites.size).toBe(0);
  expect(verifyLiteralDynamicCodeSources([], [file], file, true).typeErrorEvalSites.size).toBe(1);
});
