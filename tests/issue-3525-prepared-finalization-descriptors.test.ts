// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import {
  beginPreparedPresentationFinalization,
  completePreparedPresentationFinalization,
  prepareIrProgramPresentation,
} from "../src/compiler/ir-program-presentation.js";
import { widenNonDefaultableTypes } from "../src/compiler/output.js";

function widenedToken() {
  const ast = analyzeMultiSource(
    {
      "./entry.ts": `
export function initial(): number { return 1; }
export async function run(value: number): Promise<number> { return await (value + 1); }
`,
    },
    "./entry.ts",
  );
  const result = prepareIrProgramPresentation({
    preparation: {
      sourceFiles: ast.sourceFiles,
      entrySource: ast.entryFile,
      checker: ast.checker,
      policy: { backend: "wasmgc", target: "host" },
      deferTopLevelInit: false,
    },
    backendOptions: {
      backend: "wasmgc",
      target: "host",
      sharedExceptionTag: false,
      utf8Storage: false,
      sourceMap: false,
      moduleName: "finalization-descriptors",
    },
    output: {
      userSourceFiles: ast.sourceFiles,
      entryAst: {
        sourceFile: ast.entryFile,
        checker: ast.checker,
        program: ast.program,
        diagnostics: ast.diagnostics,
        syntacticDiagnostics: ast.syntacticDiagnostics,
      },
      multiAst: ast,
      errors: [],
      codegenOptions: { link: [], sourceMap: false },
      sourcesContent: new Map(ast.sourceFiles.map((file) => [file.fileName, file.text])),
      diagnosticAnchor: ast.entryFile,
      options: { target: "gc", optimize: false, sourceMap: false, moduleName: "finalization-descriptors" },
    },
  });
  if (result.kind !== "prepared-presentation" || !result.requiresDetachedFinalization)
    throw Error(`expected a detached presentation, got ${result.kind}`);
  const token = beginPreparedPresentationFinalization(result);
  widenNonDefaultableTypes(token.outputModule);
  return token;
}

it("rejects property reorder and descriptor flag changes on detached output", () => {
  expect(completePreparedPresentationFinalization(widenedToken()).originalEmissionUnchanged).toBe(true);

  const reordered = widenedToken();
  const row = reordered.outputModule.exports[0]!;
  const descriptor = Object.getOwnPropertyDescriptor(row, "name")!;
  expect(Reflect.ownKeys(row)).toEqual(["name", "desc"]);
  expect(Reflect.deleteProperty(row, "name")).toBe(true);
  Object.defineProperty(row, "name", descriptor);
  expect(Reflect.ownKeys(row)).toEqual(["desc", "name"]);
  expect(() => completePreparedPresentationFinalization(reordered)).toThrow(
    /^prepared presentation finalization: output-changed$/,
  );

  const changed = widenedToken();
  const target = changed.outputModule.exports[0]!;
  const original = Object.getOwnPropertyDescriptor(target, "name")!;
  Object.defineProperty(target, "name", { enumerable: !original.enumerable });
  expect(() => completePreparedPresentationFinalization(changed)).toThrow(
    /^prepared presentation finalization: output-changed$/,
  );
});
