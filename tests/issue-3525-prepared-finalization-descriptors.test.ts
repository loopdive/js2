// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import {
  beginPreparedPresentationFinalization,
  completePreparedPresentationFinalization,
  prepareIrProgramPresentation,
} from "../src/compiler/ir-program-presentation.js";
import { widenNonDefaultableTypes } from "../src/compiler/output.js";
import { preparedNumberFormatOptions, preparedPresentationPolicy } from "../src/compiler/prepared-provider-census.js";
import {
  observeModuleData,
  observedWideningMembership,
  verifyDataObservation,
} from "../src/compiler/prepared-finalization-observations.js";
import { createEmptyModule, type ValType } from "../src/ir/types.js";

function widenedToken() {
  const ast = analyzeMultiSource(
    {
      "./entry.ts": `
export function initial(): number { return 1; }
export function run(value: number): number { return ("v" + value).length; }
`,
    },
    "./entry.ts",
  );
  const result = prepareIrProgramPresentation({
    preparation: {
      sourceFiles: ast.sourceFiles,
      entrySource: ast.entryFile,
      checker: ast.checker,
      policy: preparedPresentationPolicy("wasmgc", "standalone"),
      deferTopLevelInit: false,
    },
    backendOptions: {
      backend: "wasmgc",
      target: "standalone",
      sharedExceptionTag: false,
      utf8Storage: false,
      sourceMap: false,
      moduleName: "finalization-descriptors",
      ...preparedNumberFormatOptions("wasmgc", "standalone"),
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
      options: { target: "standalone", optimize: false, sourceMap: false, moduleName: "finalization-descriptors" },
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

it.each(["original", "output", "late original", "duplicate"] as const)(
  "rejects a valid nullable reference reused from %s",
  (alias) => {
    const original = createEmptyModule(),
      output = createEmptyModule();
    const nullable = (): ValType => ({ kind: "ref_null", typeIdx: 1 });
    const firstType: ValType = { kind: "ref", typeIdx: 1 };
    const secondType: ValType = { kind: "ref", typeIdx: 1 };
    const originalRef = nullable(),
      outputRef = nullable();
    original.globals.push({ name: "original", mutable: true, type: originalRef, init: [] });
    const first: (typeof output.globals)[number] = { name: "first", mutable: true, type: firstType, init: [] };
    const second: (typeof output.globals)[number] = { name: "second", mutable: true, type: secondType, init: [] };
    output.globals.push({ name: "output", mutable: true, type: outputRef, init: [] }, first, second);
    const originalRows = observeModuleData(original),
      outputRows = observeModuleData(output);
    const widening = new Map<object, ReadonlyMap<PropertyKey, ValType>>([
      [first, new Map<PropertyKey, ValType>([["type", firstType]])],
      [second, new Map<PropertyKey, ValType>([["type", secondType]])],
    ]);
    const audit = (isObserved: ReturnType<typeof observedWideningMembership>) => {
      const replacements = new Set<object>();
      for (const row of outputRows) verifyDataObservation(row, widening.get(row.value), isObserved, replacements);
    };
    first.type = nullable();
    second.type = nullable();
    expect(() => audit(observedWideningMembership(originalRows, outputRows, widening))).not.toThrow();
    if (alias === "original") first.type = originalRef;
    else if (alias === "output") first.type = outputRef;
    else if (alias === "duplicate") second.type = first.type;
    const isObserved = observedWideningMembership(originalRows, outputRows, widening);
    if (alias === "late original") first.type = originalRef;
    expect(() => audit(isObserved)).toThrow(/^prepared presentation finalization: output-changed$/);
  },
);
