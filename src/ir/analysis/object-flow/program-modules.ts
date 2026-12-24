// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9165) The modules of a program, where the analysis can take them together: startup runs them one after the other,
// and an imported name means a declaration in another of them.
import type ts from "typescript";
import { isAwaitUsingDeclarationList } from "../../../shared/var-declaration-lists.js";
import { ts as api } from "../../../ts-api.js";
import { isResolvedBinding, type ModuleExports } from "../../modules/module-export-resolution.js";
import { moduleRequests, namesValue } from "../../modules/module-requests.js";
import { runsApart } from "./start-up.js";

type ImportBinding = ts.ImportClause | ts.ImportSpecifier;

export interface ProgramModules {
  /** In the order in which they run. */
  readonly sources: readonly ts.SourceFile[];
  /** What the import names; nothing where it is undefined, or a value without a declaration that has a name. */
  bindingOf(binding: ImportBinding): ts.Declaration | undefined;
  /** Whether code gets the value of the declaration otherwise than by an import that names it. */
  isHandedOut(declaration: ts.Declaration): boolean;
}

export const isImportBinding = (node: ts.Node): node is ImportBinding =>
  api.isImportSpecifier(node) || api.isImportClause(node);

/**
 * The modules of a program that runs `sources` in this order; undefined where one of them asks for code that is not
 * among them, or where the statements of two can take turns.
 */
export function programModules(
  sources: readonly ts.SourceFile[],
  entry: ts.SourceFile,
  checker: ts.TypeChecker,
  exports: ModuleExports,
): ProgramModules | undefined {
  const own = new Set(sources);
  const requestsModule = moduleRequests(checker);
  const handedOut = new Set<ts.Declaration>();
  const bindingOf = (binding: ImportBinding): ts.Declaration | undefined => {
    const resolution = exports.importBinding(binding);
    return resolution !== undefined && isResolvedBinding(resolution) ? resolution : undefined;
  };
  /** Code gets all exports of the module; false where one of them is not known. */
  const handOut = (module: ts.SourceFile): boolean =>
    exports.exportedNames(module).every((name) => {
      const declaration = exports.resolve(module, name);
      if (!isResolvedBinding(declaration)) return false;
      handedOut.add(declaration);
      return true;
    });
  const isKnown = (binding: ImportBinding): boolean =>
    bindingOf(binding) !== undefined || !namesValue(checker, checker.getSymbolAtLocation(binding.name!));
  const isKnownRequest = (statement: ts.Statement): boolean => {
    if (api.isImportEqualsDeclaration(statement)) return !api.isExternalModuleReference(statement.moduleReference);
    const isImport = api.isImportDeclaration(statement);
    if (!isImport && !(api.isExportDeclaration(statement) && statement.moduleSpecifier)) return true;
    if (!requestsModule(statement)) return true;
    const module = exports.moduleOf(statement.moduleSpecifier);
    if (!module || !own.has(module)) return false;
    if (!isImport) return !(statement.exportClause && api.isNamespaceExport(statement.exportClause)) || handOut(module);
    const { importClause } = statement;
    const names = importClause?.namedBindings;
    if (importClause?.name && !isKnown(importClause)) return false;
    return !names || (api.isNamespaceImport(names) ? handOut(module) : names.elements.every(isKnown));
  };
  const isKnownModule = (source: ts.SourceFile): boolean =>
    api.isExternalModule(source) &&
    !exports.mayRunBeforeItsImports(source) &&
    !waits(source) &&
    source.statements.every(isKnownRequest);
  if (!sources.every(isKnownModule) || !handOut(entry)) return undefined;
  return { sources, bindingOf, isHandedOut: (declaration) => handedOut.has(declaration) };
}

/** Whether a statement at the top of the module waits, while those of another module can run. */
const waits = (node: ts.Node): boolean =>
  api.isAwaitExpression(node) ||
  (api.isForOfStatement(node) && node.awaitModifier !== undefined) ||
  (api.isVariableDeclarationList(node) && isAwaitUsingDeclarationList(node)) ||
  (!runsApart(node) && api.forEachChild(node, waits) === true);
