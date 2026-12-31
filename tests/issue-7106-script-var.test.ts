// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 — `var` in the top-level code of a script: declared twice, with values of several types, read before its
// declaration, and merged with a function of the same name. Each script throws where it differs from Node.
import { expect, it } from "vitest";
import { runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

const CASES: Record<string, string> = {
  unique: `var a = 1; var b = a + 1; var done = b === 2; if (!done) { throw "#1"; }`,
  redeclared: `var x = 1; if (x + 1 !== 2) { throw "#2"; } var x = 5; var x; if (x !== 5) { throw "#3"; }`,
  readByFunction: `var x = 1; function f() { return x; } var x = 2; if (f() !== 2) { throw "#4"; }`,
  heterogeneous: `var x = 1; var x = "s"; if (x !== "s") { throw "#5"; }`,
  dynamicWrites: `var o = undefined; o = 4; if (o !== 4) { throw "#6"; } o = true; if (o !== true) { throw "#7"; }`,
  uninitialized: `var n, m = 2; if (n !== undefined || m !== 2) { throw "#8"; } n = 3; if (n !== 3) { throw "#9"; }`,
  readBeforeDeclaration: `if (y !== undefined) { throw "#10"; } var y = 1; if (y !== 1) { throw "#11"; }`,
  mergedWithFunction: `var g = 1; function g() { return 2; } if (g !== 1) { throw "#12"; }`,
};

it.each(Object.entries(CASES))("%s", async (_, source) => {
  expect(() => new Function(source)()).not.toThrow();
  expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
});
