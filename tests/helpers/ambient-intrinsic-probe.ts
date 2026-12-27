// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Shared by the tests of built-in names (#7118, #7189): run a script and say whether it threw, and ask
// `isAmbientIntrinsicValueUse` directly, with a real checker and the lib loaded.

import { expect } from "vitest";
import { compile } from "../../src/index.js";
import { makeIrAmbientBindingPredicate } from "../../src/ir/modules/module-bindings.js";
import { isAmbientIntrinsicValueUse } from "../../src/shared/ambient-intrinsics.js";
import { ts } from "../../src/ts-api.js";

export interface ModuleInitRun {
  readonly threw: boolean;
}

/** Compile `source` as a file and run its top-level code. */
export async function runModuleInit(
  source: string,
  { fileName }: { readonly fileName: string },
): Promise<ModuleInitRun> {
  const result = await compile(source, {
    fileName,
    allowJs: true,
    skipSemanticDiagnostics: true,
    deferTopLevelInit: true,
  });
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
  try {
    (instance.exports.__module_init as (() => void) | undefined)?.();
    return { threw: false };
  } catch {
    return { threw: true };
  }
}

/** `isAmbientIntrinsicValueUse` for every value occurrence of `name` in `source`, in order. */
export function intrinsicUseVerdicts(source: string, name: string): boolean[] {
  const fileName = "/ambient-intrinsic-predicate.js";
  const options: ts.CompilerOptions = { allowJs: true, target: ts.ScriptTarget.ES2022, noResolve: true };
  const sourceFile = ts.createSourceFile(fileName, source, options.target!, true, ts.ScriptKind.JS);
  const host = ts.createCompilerHost(options, true);
  const { fileExists, readFile, getSourceFile } = host;
  host.fileExists = (file) => file === fileName || fileExists.call(host, file);
  host.readFile = (file) => (file === fileName ? source : readFile.call(host, file));
  host.getSourceFile = (file, ...rest) => (file === fileName ? sourceFile : getSourceFile.call(host, file, ...rest));
  host.writeFile = () => {};
  const checker = ts.createProgram([fileName], options, host).getTypeChecker();
  const libOnly = makeIrAmbientBindingPredicate(checker, "every");
  const verdicts: boolean[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === name && !ts.isFunctionDeclaration(node.parent)) {
      verdicts.push(isAmbientIntrinsicValueUse(node, libOnly));
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return verdicts;
}
