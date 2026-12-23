// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8844) What an `import()` loads is parsed and linked when it is loaded (§16.2.1.6.1.2): a module with an error is no
 * error of the program, and its import rejects with a SyntaxError. Such a module, and one that imports it, is left out
 * of the compiled program. A module the entry imports keeps its error: the program has none without it.
 *
 * The errors known here are certain ones: an import or export of a name that resolves to no binding or to several, and
 * two declarations of one top-level name. The parser and the other early-error rules also report valid JavaScript
 * (`export { x as \u03bc }`), so what they say of a module stays a matter of the program's own gates.
 */
import type { MultiTypedAST } from "../checker/index.js";
import { programDynamicImports, type UnlinkedModules } from "../ir/modules/dynamic-imports.js";
import { createModuleExports, type ModuleExports } from "../ir/modules/module-export-resolution.js";
import { ts } from "../ts-api.js";
import { createEarlyErrorContext } from "./early-errors/context.js";
import { checkDuplicateLexicalDeclarations } from "./early-errors/duplicates.js";

/** `ast` without the modules that do not link, and those with what is wrong with each. */
export function linkedProgram(ast: MultiTypedAST): { readonly ast: MultiTypedAST; readonly unlinked: UnlinkedModules } {
  const { checker, sourceFiles, entryFile: entrySource } = ast;
  const { deferred, requested } = programDynamicImports({ checker, sourceFiles, entrySource });
  const unlinked = new Map<ts.SourceFile, string>();
  if (deferred.size === 0) return { ast, unlinked };
  const moduleExports = createModuleExports(checker, sourceFiles);
  for (const module of deferred) {
    const error = duplicateDeclaration(module) ?? unresolvedName(moduleExports, module);
    if (error !== undefined) unlinked.set(module, error);
  }
  // The map grows while it is walked: an importer of an importer does not link either.
  for (const [module, error] of unlinked)
    for (const importer of deferred)
      if (!unlinked.has(importer) && requested(importer).includes(module)) unlinked.set(importer, error);
  if (unlinked.size === 0) return { ast, unlinked };
  const isLinked = (source: ts.SourceFile | undefined): boolean => source === undefined || !unlinked.has(source);
  return {
    ast: {
      ...ast,
      sourceFiles: sourceFiles.filter(isLinked),
      diagnostics: ast.diagnostics.filter(({ file }) => isLinked(file)),
      syntacticDiagnostics: ast.syntacticDiagnostics.filter(({ file }) => isLinked(file)),
    },
    unlinked,
  };
}

/** §16.2.1.1: a module's functions are among the names it declares once. */
function duplicateDeclaration(module: ts.SourceFile): string | undefined {
  const context = createEarlyErrorContext(module, { moduleGoal: true });
  checkDuplicateLexicalDeclarations(context, module, true);
  return context.errors[0]?.message;
}

/** §16.2.1.6.4 InitializeEnvironment steps 1 and 7: an indirect export or an import that resolves to no one binding. */
function unresolvedName({ importBinding, resolve }: ModuleExports, module: ts.SourceFile): string | undefined {
  const unresolved = (name: ts.ModuleExportName, resolution: ReturnType<typeof resolve> | undefined) =>
    resolution === "missing" || resolution === "ambiguous"
      ? [`'${name.text}' resolves to no binding (${resolution})`]
      : [];
  const errors = module.statements.flatMap((statement) => {
    if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause))
      return statement.exportClause.elements
        .filter((specifier) => !ts.isTypeOnlyExportDeclaration(specifier))
        .flatMap(({ name }) => unresolved(name, resolve(module, name.text)));
    if (!ts.isImportDeclaration(statement) || !statement.importClause || statement.importClause.isTypeOnly) return [];
    const { importClause: clause } = statement;
    const named = clause.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : [];
    return [
      ...(clause.name ? unresolved(clause.name, importBinding(clause)) : []),
      ...named
        .filter((specifier) => !specifier.isTypeOnly)
        .flatMap((specifier) => unresolved(specifier.propertyName ?? specifier.name, importBinding(specifier))),
    ];
  });
  return errors[0];
}
