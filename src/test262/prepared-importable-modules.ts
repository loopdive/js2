// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8894) The modules a strict Prepared compile gets beside its program for its `import()` calls
 * (`Test262CompileOptions.importableModules`). A static import of a module that cannot be linked is an error of the
 * program; an `import()` of it rejects with that SyntaxError when it runs, and nothing the module requests runs either.
 */
import type { MultiTypedAST } from "../checker/index.js";
import { normalizeMultiFileName } from "../checker/multi-file-paths.js";
import { sourceFailsCompileGates } from "../compiler.js";
import type { CompileOptions } from "../index.js";
import { createModuleExports, importedModule, programModuleOf } from "../ir/modules/module-export-resolution.js";
import { moduleRequests } from "../ir/modules/module-requests.js";
import { unlinkedName } from "../ir/modules/prepared-import-refusals.js";
import { ts } from "../ts-api.js";

type Files = Record<string, string>;

/** What stands for a module that cannot be linked. */
const UNLINKABLE = `throw new SyntaxError("The module cannot be linked");`;

const MODULE_GOAL: Partial<CompileOptions> = { scriptGoal: false, inferModuleStrictArguments: true };

/** The names of the `importable` modules as the analysis spells them. */
export const importableNames = (importable: Files | undefined): ReadonlySet<string> =>
  new Set(Object.keys(importable ?? {}).map(normalizeMultiFileName));

/** `files` with each module of `names` that cannot be linked replaced by one that throws the SyntaxError. */
export function linkableFiles(
  files: Files,
  names: ReadonlySet<string>,
  analyze: (files: Files) => MultiTypedAST,
  options: CompileOptions,
): Files {
  if (names.size === 0) return files;
  const broken = unlinkableModules(analyze(files), names, { ...options, ...MODULE_GOAL });
  if (broken.size === 0) return files;
  return Object.fromEntries(
    Object.entries(files).map(([name, text]) => [name, broken.has(normalizeMultiFileName(name)) ? UNLINKABLE : text]),
  );
}

/** The modules of `names` with a syntax or early error or an unlinked name, and those that request one, directly or not. */
function unlinkableModules(ast: MultiTypedAST, names: ReadonlySet<string>, options: CompileOptions): Set<string> {
  const modules = ast.sourceFiles.filter(({ fileName }) => names.has(normalizeMultiFileName(fileName)));
  const moduleExports = createModuleExports(ast.checker, ast.sourceFiles);
  const holdsUnlinkedName = (node: ts.Node): boolean =>
    unlinkedName(moduleExports, node) !== undefined || ts.forEachChild(node, holdsUnlinkedName) === true;
  const broken = new Set(
    modules.filter((module) => sourceFailsCompileGates(module, ast, options) || holdsUnlinkedName(module)),
  );
  const moduleOf = programModuleOf(ast.checker, ast.sourceFiles);
  const requests = moduleRequests(ast.checker);
  const requestsBroken = (module: ts.SourceFile): boolean =>
    module.statements.some((statement) => broken.has(importedModule(moduleOf, requests, statement)!));
  for (let size = -1; size !== broken.size; ) {
    size = broken.size;
    modules.filter(requestsBroken).forEach((module) => broken.add(module));
  }
  return new Set([...broken].map(({ fileName }) => normalizeMultiFileName(fileName)));
}
