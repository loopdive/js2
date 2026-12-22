// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { constants, runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

import { rejectsLiteralEvalText } from "../src/ir/eval/literal-dynamic-code.js";
import { ts } from "../src/ts-api.js";

it.each([
  'eval("return;")',
  '(0,eval)("return 1")',
  'eval("if(false){return 1;}")',
  'eval("class C { static { return; } }")',
  'eval("throw 1; return 2;")',
])(
  "raises SyntaxError before executing the script in %s",
  async (call) => {
    const source = `function run(){var caught;try{${call}}catch(e){caught=e}if(!(caught instanceof SyntaxError))throw 1;}run();`;
    expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
    expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
  },
  90000,
);

it("does not satisfy an incorrect exception check", async () => {
  const source = 'try {eval("return;")}catch(e){if(e instanceof SyntaxError)throw 1;}';
  expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).toThrow();
  expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("threw");
}, 90000);

it.each([
  "(function(){return;})",
  "function f(){ return 1 }",
  "(()=>{return 2;})",
  "await + 1",
  "({ get x(){ return 2; } })",
])("keeps a valid Script out of the syntax rejection proof for %s", (text) => {
  const file = ts.createSourceFile(
    "test.js",
    "eval(" + JSON.stringify(text) + ");",
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const statement = file.statements[0];
  if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression))
    throw new Error("expected an eval call");
  expect(rejectsLiteralEvalText(statement.expression)).toBe(false);
  expect(() => runInNewContext(text, { await: 1 })).not.toThrow();
});
