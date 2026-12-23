// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6880 group 3 (#5385 S3-j) — a callback HOF over an externref-carried array
// walks the array itself, not a snapshot.
//
// With a live direct `eval` (every test262 row has one through the harness
// `$262.evalScript` shim) the native regime widens script globals to externref.
// `srcArr.filter(cb)` then rebuilt the receiver into a fresh vec before the
// loop, so a callback that writes, deletes or truncates `srcArr` was invisible
// (`Array.prototype.filter` 15.4.4.20-9-{2,3,4}).

import { describe, expect, it } from "vitest";
import { compile, readStandaloneStdout } from "./equivalence/standalone-helpers.js";

async function runScript(body: string): Promise<number> {
  const source = `
    var evalSink = function (text) { return eval(text); };
    ${body}
  `;
  const result = await compile(source, {
    fileName: "issue-6880.js",
    allowJs: true,
    skipSemanticDiagnostics: true,
    deferTopLevelInit: true,
    semanticProviders: "native-first",
  });
  expect(result.success, result.errors.map((error) => error.message).join("; ")).toBe(true);
  expect(result.targetProfile?.nativeRegime).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  (instance.exports as { __module_init?: () => void }).__module_init?.();
  const logs = readStandaloneStdout(instance);
  expect(logs).toHaveLength(1);
  return Number(logs[0]);
}

describe("#6880 g3 — filter over an eval-widened array global sees the callback's writes", () => {
  it.each([
    ["writes", "srcArr[2] = -1; srcArr[4] = -1;", 3],
    ["deletes", "delete srcArr[2]; delete srcArr[4];", 3],
    ["truncates", "srcArr.length = 2;", 2],
  ])("callback %s", async (_label, mutation, expected) => {
    const value = await runScript(`
      var srcArr = [1, 2, 3, 4, 5];
      function callbackfn(val) { ${mutation} return val > 0; }
      console.log(String(srcArr.filter(callbackfn).length));
    `);
    expect(value).toBe(expected);
  });
});
