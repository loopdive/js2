// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8894) The modules a strict Prepared compile gets beside its program for its `import()` calls
 * (`Test262CompileOptions.importableModules`). A static import of a module that cannot be linked is an error of the
 * program; an `import()` of it rejects with that SyntaxError when it runs, and nothing the module requests runs either.
 */
import type { MultiTypedAST } from "../checker/index.js";
import { normalizeMultiFileName } from "../checker/multi-file-paths.js";
import { sourceFailsToParse } from "../compiler.js";
import type { CompileOptions } from "../index.js";
import { createModuleExports } from "../ir/modules/module-export-resolution.js";
import { moduleRequests } from "../ir/modules/module-requests.js";
import { unlinkedName } from "../ir/modules/prepared-import-refusals.js";
import { ts } from "../ts-api.js";

type Files = Record<string, string>;

/** What stands for a module that cannot be linked, by why: it, or one it requests, does not parse or link, or is absent. */
const UNLINKABLE = `throw new SyntaxError("The module cannot be linked");`;
const ABSENT = `throw new TypeError("Cannot find module");`;

const MODULE_GOAL: Partial<CompileOptions> = { scriptGoal: false, inferModuleStrictArguments: true };

/** The names of the `importable` modules as the analysis spells them. */
export const importableNames = (importable: Files | undefined): ReadonlySet<string> =>
  new Set(Object.keys(importable ?? {}).map(normalizeMultiFileName));

/** `files`, with each module of `names` that cannot be linked replaced by one that throws, and their analysis. */
export function linkedGraph(
  files: Files,
  names: ReadonlySet<string>,
  analyze: (files: Files) => MultiTypedAST,
  options: CompileOptions,
): { readonly files: Files; readonly ast: MultiTypedAST } {
  const ast = analyze(files);
  const unlinkable = names.size === 0 ? new Map<string, string>() : unlinkableModules(ast, names, options);
  if (unlinkable.size === 0) return { files, ast };
  const linked = Object.fromEntries(
    Object.entries(files).map(([name, text]) => [name, unlinkable.get(normalizeMultiFileName(name)) ?? text]),
  );
  return { files: linked, ast: analyze(linked) };
}

/** What stands for each module of `names` that cannot be linked, itself or for one it requests, directly or not. */
function unlinkableModules(
  { checker, sourceFiles, syntacticDiagnostics }: MultiTypedAST,
  names: ReadonlySet<string>,
  options: CompileOptions,
): ReadonlyMap<string, string> {
  const moduleExports = createModuleExports(checker, sourceFiles);
  const requests = moduleRequests(checker);
  const holdsUnlinkedName = (node: ts.Node): boolean =>
    unlinkedName(moduleExports, node) !== undefined || ts.forEachChild(node, holdsUnlinkedName) === true;
  const standIns = new Map<ts.SourceFile, string>();
  const standIn = (module: ts.SourceFile): string | undefined => {
    if (sourceFailsToParse(module, { syntacticDiagnostics }, { ...options, ...MODULE_GOAL })) return UNLINKABLE;
    for (const statement of module.statements) {
      if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
      if (!statement.moduleSpecifier || !requests(statement)) continue;
      const requested = moduleExports.moduleOf(statement.moduleSpecifier);
      const text = requested ? standIns.get(requested) : ABSENT;
      if (text) return text;
    }
    return holdsUnlinkedName(module) ? UNLINKABLE : undefined;
  };
  const modules = sourceFiles.filter(({ fileName }) => names.has(normalizeMultiFileName(fileName)));
  for (let size = -1; size !== standIns.size; ) {
    size = standIns.size;
    for (const module of modules) {
      const text = standIns.has(module) ? undefined : standIn(module);
      if (text) standIns.set(module, text);
    }
  }
  return new Map([...standIns].map(([{ fileName }, text]) => [normalizeMultiFileName(fileName), text]));
}
