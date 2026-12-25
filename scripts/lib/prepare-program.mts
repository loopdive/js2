// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839) One file as the whole program of the standalone Prepared path, up to its final IR, for the tools that print
// what the compiler knows about a program.
import type ts from "typescript";
import { analyzeMultiSource } from "../../src/checker/index.ts";
import { preparedSourceOptions } from "../../src/compiler/prepared-code-strictness.ts";
import { preparedPresentationPolicy } from "../../src/compiler/prepared-provider-census.ts";
import { standaloneSourceAnalysis } from "../../src/compiler/prepared-source-analysis.ts";
import type { AbortBodies } from "../../src/ir/control-flow/abort-bodies.ts";
import { prepareWholeIrProgram } from "../../src/ir/prepared-program/program-preparation.ts";

export type CheckerView = (checker: ts.TypeChecker) => ts.TypeChecker;

export function prepareProgram(
  fileName: string,
  text: string,
  {
    view = (checker) => checker,
    unlowerableBodies,
    backend = "wasmgc",
  }: { view?: CheckerView; unlowerableBodies?: AbortBodies; backend?: "wasmgc" | "linear" } = {},
) {
  const entry = `./${fileName}`;
  const ast = analyzeMultiSource({ [entry]: text }, entry, undefined, {
    ...standaloneSourceAnalysis(false),
    allowJs: true,
  });
  const lane = { backend, target: "standalone" } as const;
  const checker = view(ast.checker);
  const prepare = () =>
    prepareWholeIrProgram({
      sourceFiles: ast.sourceFiles,
      entrySource: ast.entryFile,
      checker,
      policy: preparedPresentationPolicy(lane.backend, lane.target),
      deferTopLevelInit: false,
      unlowerableBodies,
      ...preparedSourceOptions({}, lane),
    });
  return { source: ast.entryFile, checker: ast.checker, prepare };
}
