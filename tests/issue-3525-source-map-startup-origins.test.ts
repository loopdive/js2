// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// DATA relational validation controls, never genuine frontend-origin proof.
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { prepareIrProgramSources } from "../src/ir/prepared-program/program-source.js";
describe("B3 startup DATA exact occurrence relations", () => {
  it("retains original uninitialized module binding semantic refusal", () => {
    const ast = analyzeMultiSource(
      {
        "./entry.ts":
          "let a: number = 1, b: number; export function read(): number { return a; } a = a * 10 + 3; a = a + 4;",
      },
      "./entry.ts",
    );
    const result = prepareIrProgramSources({
      sourceFiles: ast.sourceFiles,
      entrySource: ast.entryFile,
      checker: ast.checker,
      policy: { target: "host", backend: "wasmgc" },
      deferTopLevelInit: false,
    });
    expect(result.kind).toBe("unsupported");
    if (result.kind === "prepared") throw new Error("original refusal disappeared");
    expect(result.detail).toContain("Phase 1 requires an initializer for 'b'");
    expect(
      prepareIrProgramSources({
        sourceFiles: ast.sourceFiles,
        entrySource: ast.entryFile,
        checker: ast.checker,
        policy: { target: "host", backend: "wasmgc" },
        deferTopLevelInit: false,
        sourceMap: {
          kind: "capture-source-map",
          sources: ast.sourceFiles.map((sourceFile) => ({
            sourceFile,
            projection: { originalText: sourceFile.text, analyzedText: sourceFile.text, stages: [] },
          })),
        },
      } as Parameters<typeof prepareIrProgramSources>[0]),
    ).toEqual(result);
  });
});
