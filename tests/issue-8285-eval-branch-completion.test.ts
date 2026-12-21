// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { constants, runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { preparedScriptRefusal, runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

it.each([
  "1; if (false) 3;",
  "1; if (true) { 3; ; } else 4;",
  "1; if (true) { 3; if (false) 4; }",
  "1; if (false) 3; else {false;}",
  "2; do { 3; if (true) break; 4; } while (false)",
  "2; do { 3; if (true) { 5; continue; } 4; } while (false)",
  "2; do { 3; if (false) { 5; continue; } 4; } while (false)",
  "2; while (false) 5;",
  "2; while (true) { 5; break; }",
  "2; for (;false;) 5;",
  "2; for (;;) { 5; break; }",
])("preserves the branch or iteration value of %s", async (text) => {
  const expected = runInNewContext(text, constants.DONT_CONTEXTIFY);
  const source = `if (eval(${JSON.stringify(text)}) !== ${JSON.stringify(expected)}) throw 1;`;
  expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
});
it.each(["if (true) { 3; while (false) 7; }", "while (false) { 3; try { 5; } finally { 7; } }"])(
  "refuses unsupported completion flow in %s",
  async (text) => {
    expect(
      await preparedScriptRefusal(`var result=eval(${JSON.stringify(text)});`, "test.js", TEST262_SCRIPT),
    ).toBeDefined();
  },
);
