// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What a source exports by name, read from its syntax and its checker: the local `export { … }` clauses the
 * module-init plan joins, and (#7842) the declarations the Prepared path exports as values.
 */
import { ts } from "../ts-api.js";
import { isClassValueDeclaration } from "../shared/class-syntax.js";
import { hasExportModifier } from "../shared/declaration-modifiers.js";

/** The specifiers of a local `export { … }` clause (no module specifier) with their local names; else undefined. */
export function localExportSpecifiers(
  statement: ts.Statement,
): readonly { readonly element: ts.ExportSpecifier; readonly localName: string }[] | undefined {
  if (!ts.isExportDeclaration(statement) || statement.moduleSpecifier || !statement.exportClause) return undefined;
  if (!ts.isNamedExports(statement.exportClause)) return [];
  return statement.exportClause.elements.map((element) => ({
    element,
    localName: (element.propertyName ?? element.name).text,
  }));
}

/** The declaration a local export specifier names, as the checker resolves it (a nested namesake is not it). */
export function exportSpecifierDeclaration(
  element: ts.ExportSpecifier,
  checker: ts.TypeChecker,
): ts.Declaration | undefined {
  return checker.getExportSpecifierLocalTargetSymbol(element)?.valueDeclaration;
}

/**
 * (#7842) The declarations `file` exports as values: a function with a body or a class with a binding that an
 * `export` modifier marks, and the declaration each value specifier of a local `export { … }` names. A type-only
 * export (`export type { C }`, `export { type C }`) exports no value.
 */
export function exportedDeclarations(file: ts.SourceFile, checker: ts.TypeChecker): ReadonlySet<ts.Declaration> {
  const exported = new Set<ts.Declaration>();
  for (const statement of file.statements) {
    if (
      ((ts.isFunctionDeclaration(statement) && statement.body) || isClassValueDeclaration(statement)) &&
      hasExportModifier(statement)
    )
      exported.add(statement);
    if (ts.isExportDeclaration(statement) && statement.isTypeOnly) continue;
    for (const { element } of localExportSpecifiers(statement) ?? []) {
      const declaration = element.isTypeOnly ? undefined : exportSpecifierDeclaration(element, checker);
      if (declaration) exported.add(declaration);
    }
  }
  return exported;
}
