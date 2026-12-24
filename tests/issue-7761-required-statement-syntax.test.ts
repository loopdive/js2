// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { detectEarlyErrors } from "../src/compiler/early-errors/index.js";
import {
  compile,
  requiredPreparedEmission,
  requiredPreparedFrontendFailure,
} from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { ts } from "../src/ts-api.js";

const options = {
  fileName: "test.js",
  allowJs: true,
  scriptGoal: true,
  skipSemanticDiagnostics: true,
  target: "standalone",
  backend: "wasmgc",
  optimize: false,
  sourceMap: false,
  wholeProgram: { kind: "prepared-program-required", version: 1 },
} as const;

const errorsFor = (source: string) =>
  detectEarlyErrors(ts.createSourceFile("test.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS), {
    scriptGoal: true,
  });

describe("#7761 required statement syntax", () => {
  it.each([
    ["if () {}", /expected in if statement/],
    ["if (true) else {}", /expected in if statement/],
    ["for () {}", /expected in for statement/],
    ["delete = 1;", /expected after unary operator/],
    ["typeof = 1;", /expected after unary operator/],
    ["void = 1;", /expected after unary operator/],
    ["throw = 1;", /expected before binary operator/],
    ["{} * 1;", /expected before binary operator/],
    ["function f() { &1; }", /expected before binary operator/],
    ["in = 1;", /expected before binary operator/],
    ["instanceof = 1;", /expected before binary operator/],
  ])("diagnoses missing syntax in %s", (source, message) => {
    expect(() => runInNewContext(source)).toThrow(/Unexpected token/);
    expect(errorsFor(source)).toEqual(
      expect.arrayContaining([expect.objectContaining({ message: expect.stringMatching(message) })]),
    );
  });

  it.each([
    ["if (false); else {} for (;;) break;", []],
    [
      "var let; for (let = 1; ; ) break;",
      ["A 'break' statement can only be used within an enclosing iteration or switch statement"],
    ],
    [
      "async function await() {} if (!(await instanceof Function)) throw 1;",
      ["'await' is not allowed as an identifier in an async function"],
    ],
    ["function* f() { yield * [1]; }", []],
  ] as const)("preserves the prior diagnostic result for valid syntax in %s", (source, existingDiagnostics) => {
    expect(() => runInNewContext(source)).not.toThrow();
    expect(errorsFor(source).map((error) => error.message)).toEqual(existingDiagnostics);
  });

  it("reports a genuine frontend rejection before lowering", async () => {
    const source = "for (\n) { break; }";
    const result = await compile(source, options);
    expect(result.success).toBe(false);
    expect(requiredPreparedEmission(result)).toBeUndefined();
    expect(requiredPreparedFrontendFailure(result)).toMatchObject({
      phase: "early",
      diagnostics: [{ message: "Expression or semicolon expected in for statement", severity: "error" }],
      sources: [{ file: "test.js", text: source }],
    });
  });

  it.each(["===", "!=="])("runs a Script with HTML comments and an optional loop head (%s)", async (comparison) => {
    const source = `var n = 0;\n<!-- open\nn += 1;\n--> close\nif (n ${comparison} 1); else throw 1; for (;;) break;`;
    const result = await compile(source, { ...options, emitWat: true });
    expect(result.success, JSON.stringify(result.errors)).toBe(true);
    expect(requiredPreparedEmission(result)).toBeDefined();
    // What does not throw runs while compiling (#9059).
    expect(/^\s*\(start \d+\)/m.test(result.wat)).toBe(comparison === "!==");
    const execute = () => instantiatePreparedArtifact(result);
    if (comparison === "===") {
      expect(() => runInNewContext(source)).not.toThrow();
      expect(execute).not.toThrow();
    } else {
      expect(() => runInNewContext(source)).toThrow();
      expect(execute).toThrow(WebAssembly.Exception);
    }
  });
});
