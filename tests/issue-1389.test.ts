// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #1389 — in a script `var` and `function` may share a name; a name that `let`, `class` or a block's function declares
// may not be declared by `var` too.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { printedLines } from "./helpers/both-answers.js";

describe("#1389 one name declared twice", () => {
  it("a script's var and function share a name", async () => {
    expect(
      await printedLines(`var a; function a() {} function b() {} var b; console.log(typeof a, typeof b);`),
    ).toEqual(["function function"]);
  });

  it.each([
    "let x; var x;",
    "class X {} var X;",
    "function f() { { function x() {} var x = 2; } }",
    "function f() { { let x = 1; var x = 2; } }",
  ])("refuses %s", async (source) => {
    const { success, errors } = await compile(source, { fileName: "script.js", skipSemanticDiagnostics: true });
    expect(success, errors.map(({ message }) => message).join("\n")).toBe(false);
  });
});
