// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { constants, runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { preparedScriptRefusal, runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

it.each([
  "9; while(false) { 2; }",
  "9; for(;false;) { 2; }",
  "9; do { 3; void 0; } while(false)",
  "do { { 1; 0; } continue; 4; } while(false)",
  "while(true) { 2; { ; break; } 4; }",
  "for(;;) { false; break; }",
])("returns the completion of %s", async (text) => {
  const value = runInNewContext(text, constants.DONT_CONTEXTIFY);
  const source = `"use strict"; if(eval(${JSON.stringify(text)}) !== ${JSON.stringify(value)}) throw 1;`;
  expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
});

it.each(["eval", "(0, eval)"])("shares Script storage across iterations of %s", async (callee) => {
  const source = `var count=0, seen, value;
    value = ${callee}("while(count < 3) { count = count + 1; seen = count * 2; continue; seen = 99; }");
    if (count !== 3 || seen !== 6 || value !== 6 || globalThis.seen !== 6) throw 1;`;
  expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
});

it.each([
  'var result=eval("while(false) { missing=1; }");',
  'let x; var result=eval("do x=1; while(false)");',
  'var x; var result=eval("do x=(x=1); while(false)");',
  'var result=eval("do { 2; if(false) 3; } while(false)");',
  'var x; globalThis.eval=function(){return 0}; var result=eval("do x=1; while(false)");',
])("declines an unproven loop site in %s", async (source) => {
  expect(await preparedScriptRefusal(source, "test.js", TEST262_SCRIPT)).toBeDefined();
});

it.each(["while(true){42;break;}", "switch(1){case 1:42;}"])(
  "keeps the completion in the caller at the inherited strict chunk boundary for %s",
  async (tail) => {
    const text = "0;".repeat(15) + tail;
    const source = `"use strict"; if(eval(${JSON.stringify(text)}) !== 42) throw 1;`;
    expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
  },
);
