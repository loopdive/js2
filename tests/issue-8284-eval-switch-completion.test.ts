// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { constants, runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { preparedScriptRefusal, runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

const cases = [
  "7; switch (0) {}",
  "7; switch (1) { case 2: 8; }",
  "7; switch (1) { default: 9; case 1: break; }",
  'switch ("a") { case "a": 3; default: { ; break; } }',
  'switch ("b") { case "a": 3; default: 4; case "b": "last"; }',
  "switch (2) { case 2: 1; { 5; } break; default: 9; }",
  "switch (2) { case 2: 1; void 0; break; }",
  "switch (2) { default: 1; case 3: false; }",
  "7; do { switch (1) { case 1: { 3; continue; } } } while (false)",
  "7; do switch (1) { case 1: continue; } while (false)",
];
for (const callee of ["eval", "(0, eval)"]) {
  it.each(cases)(callee + " preserves the completion of %s", async (text) => {
    const value = runInNewContext(text, constants.DONT_CONTEXTIFY);
    const source = `"use strict"; if (${callee}(${JSON.stringify(text)}) !== ${JSON.stringify(value)}) throw 1;`;
    expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
  });
}
it("runs prefix, discriminant, selected tests and values once in order", async () => {
  const source = `var state = { log: "" };
 var result = eval("state.log += 'a'; switch ((state.log += 'b', 2)) { case (state.log += 'c', 3): state.log += 'd'; break; default: state.log += 'e'; case (state.log += 'f', 2): state.log += 'g'; break; case (state.log += 'h', 4): state.log += 'i'; }");
 if (result !== "abcfg" || state.log !== "abcfg") throw 1;`;
  expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
  expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
});
it.each([
  "switch (1) { case 1: 3; if (false) 4; }",
  "do { switch (1) { default: 3; } } while (1)",
  "switch (1) { default: 3; switch (2) {} }",
])("refuses unsupported completion flow in %s", async (text) => {
  expect(
    await preparedScriptRefusal(`var result=eval(${JSON.stringify(text)});`, "test.js", TEST262_SCRIPT),
  ).toBeDefined();
});
