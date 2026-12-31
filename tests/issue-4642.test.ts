// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#4642) A function that falls off its end answers `undefined`, not `null`; so does one made by `Function(text)`.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

async function compileStandalone(body: string) {
  const result = await compile(`export function test(): number { ${body} }`, {
    allowJs: true,
    fileName: "issue-4642.ts",
    skipSemanticDiagnostics: true,
    target: "standalone",
  });
  expect(result.success, result.errors.map((error) => `L${error.line}: ${error.message}`).join("\n")).toBe(true);
  return result;
}

/** Compile `body` as `test()` and run it with NO imports at all. */
async function runHostFree(body: string): Promise<number> {
  const result = await compileStandalone(body);
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  return (instance.exports as { test(): number }).test();
}

/**
 * 1 = `undefined`, 2 = `null`, 3 = a number, 4 = anything else. Classifying
 * rather than asserting `=== undefined` keeps a regression legible: the whole
 * bug was `undefined` degrading into `null`, and both are falsy.
 */
const TAG = `function __tag(v) {
  if (typeof v === "undefined") return 1;
  if (v === null) return 2;
  if (typeof v === "number") return 3;
  return 4;
}`;

describe("#4642 — a lifted function that falls off its end completes with `undefined`", () => {
  it("answers `undefined` for a constant-body `Function(...)` product (the reported repro)", async () => {
    // Base: 2 (null). This is `Function("")()` from the issue title.
    expect(await runHostFree(`${TAG} return __tag(Function("")());`)).toBe(1);
  });

  it("keeps the whole reported string round-trip", async () => {
    // The issue's one-liner: `String(h()) + "|" + String(g())`, base
    // "undefined|null", spec "undefined|undefined".
    expect(
      await runHostFree(`
        function h(){}
        var g = Function("");
        var s = String(h()) + "|" + String(g());
        if (s === "undefined|undefined") return 1;
        if (s === "undefined|null") return 2;
        return 9;
      `),
    ).toBe(1);
  });

  it("answers `undefined` for every constant-body shape that falls off the end", async () => {
    // Base digits were 2,1,2,2,2,2 — only the EXPLICIT `return;` was right,
    // which is exactly why the defect read as an "implicit completion" bug.
    expect(
      await runHostFree(`${TAG}
        var code = 0;
        code = code * 10 + __tag(Function("")());
        code = code * 10 + __tag(Function("return;")());
        code = code * 10 + __tag(Function("var x = 1;")());
        code = code * 10 + __tag(Function("1+2;")());
        code = code * 10 + __tag(new Function("")());
        code = code * 10 + __tag(Function("a", "")(5));
        return code;
      `),
    ).toBe(111111);
  });

  it("answers `undefined` for a NESTED function declaration that falls off its end", async () => {
    // The general defect behind the Function(...) symptom — no `Function`
    // anywhere. Base: 2 (null). `{}` forces the externref return slot; the
    // `if (a)` keeps the fall-off reachable so nothing folds it away.
    expect(await runHostFree(`${TAG} function nd(a) { if (a) return {}; } return __tag(nd(0));`)).toBe(1);
  });

  // #8896 gap: `Function` with a text made at run time throws (a limit named in docs/cli.md).
  it.fails("answers `undefined` for a body text made at run time", async () => {
    const probe = `${TAG}
      var code = 0;
      var bodies = ["", "return undefined;", "return null;", "return 7;"];
      for (var i = 0; i < 4; i++) code = code * 10 + __tag(Function(bodies[i])());
      return code;
    `;
    // 1 = undefined, 1 = undefined, 2 = null, 3 = number.
    expect(await runHostFree(probe)).toBe(1123);
  });
});
