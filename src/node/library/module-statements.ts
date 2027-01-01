// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What an `import … from` and an `export … from` take of the module they name. */
import { LOADER_EXPORT } from "../../shared/contracts/cjs-loader-abi.js";
import { ts } from "../../ts-api.js";

export type ModuleStatement = ts.ImportDeclaration | ts.ExportDeclaration;

/** Whether `node` names a module: an `export` without `from` does not. */
export const isModuleStatement = (node: ts.Node): node is ModuleStatement =>
  ts.isImportDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined);

export const specifierOf = ({ moduleSpecifier }: ModuleStatement): string => (moduleSpecifier as ts.StringLiteral).text;

export function namedElements(statement: ModuleStatement): readonly (ts.ImportSpecifier | ts.ExportSpecifier)[] {
  const names = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : statement.exportClause;
  return names && (ts.isNamedImports(names) || ts.isNamedExports(names)) ? names.elements : [];
}

/** The member that `a as b` takes. */
export const elementMember = ({ propertyName, name }: ts.ImportSpecifier | ts.ExportSpecifier): string =>
  (propertyName ?? name).text;

/** Whether it takes the module as an object with all members: `import * as util`, `export * from "util"`. */
export function takesNamespace(statement: ModuleStatement): boolean {
  if (ts.isExportDeclaration(statement)) return !statement.exportClause || ts.isNamespaceExport(statement.exportClause);
  const bindings = statement.importClause?.namedBindings;
  return bindings !== undefined && ts.isNamespaceImport(bindings);
}

/** The names an import gives the module as a whole: of js2's modules of Node, the default is that too. */
export function wholeNames(statement: ts.ImportDeclaration): string[] {
  const { importClause } = statement;
  const bindings = importClause?.namedBindings;
  return [
    importClause?.name,
    bindings && ts.isNamespaceImport(bindings) ? bindings.name : undefined,
    ...namedElements(statement)
      .filter((element) => elementMember(element) === "default")
      .map(({ name }) => name),
  ].flatMap((name) => (name ? [(name as ts.Identifier).text] : []));
}

/** The name of `import { __cjs_load as f } from "util"`, which a `require` became (`cjs-module-loader.ts`). */
export const loaderName = (statement: ts.ImportDeclaration): string | undefined =>
  namedElements(statement).find((element) => elementMember(element) === LOADER_EXPORT)?.name.text;

/** The members it takes by name, without types; `"all"` where an export passes the module on as a whole. */
export function namedMembers(statement: ModuleStatement): Set<string> | "all" {
  const members = namedElements(statement)
    .filter(({ isTypeOnly }) => !isTypeOnly)
    .map(elementMember);
  if (ts.isExportDeclaration(statement) && (takesNamespace(statement) || members.includes("default"))) return "all";
  return new Set(members.filter((name) => name !== "default" && name !== LOADER_EXPORT));
}
