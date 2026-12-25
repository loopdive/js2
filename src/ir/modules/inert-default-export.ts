// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8093) The `export default <expression>` whose evaluation nobody can observe while nobody reads it: the Prepared
 * module-init leaves it out. Any other is evaluated at its statement into its `*default*` home (§16.2.3.7), or
 * refused in a module that can have none (`prepared-import-refusals.ts`).
 */
import { ts } from "../../ts-api.js";
import { identifierValueSymbol } from "../../shared/binding-writes.js";
import { isResolvedBinding, type ModuleExports } from "./module-export-resolution.js";

/**
 * Whether `value`, what `statement` exports, is observably inert: a literal, a function or arrow
 * expression (whose code then need not be lowered), an array or object literal of inert values, or a name initialized
 * by then (a `var`, a function, a declaration of its module before the statement, a namespace import, or an import of
 * a function declaration).
 */
export function isInertDefaultExport(
  checker: ts.TypeChecker,
  moduleExports: ModuleExports,
  statement: ts.ExportAssignment,
  value: ts.Expression = statement.expression,
): boolean {
  const inert = (node: ts.Expression): boolean => isInertDefaultExport(checker, moduleExports, statement, node);
  if (ts.isParenthesizedExpression(value)) return inert(value.expression);
  if (ts.isPrefixUnaryExpression(value))
    return ts.isLiteralExpression(value.operand) && !ts.isBigIntLiteral(value.operand);
  if (ts.isArrayLiteralExpression(value))
    return value.elements.every((element) => ts.isOmittedExpression(element) || inert(element));
  if (ts.isObjectLiteralExpression(value))
    return value.properties.every(
      (property) =>
        (ts.isShorthandPropertyAssignment(property) && inert(property.name)) ||
        (ts.isPropertyAssignment(property) && !ts.isComputedPropertyName(property.name) && inert(property.initializer)),
    );
  if (
    ts.isLiteralExpression(value) ||
    ts.isFunctionExpression(value) ||
    ts.isArrowFunction(value) ||
    value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword ||
    value.kind === ts.SyntaxKind.NullKeyword
  )
    return true;
  return ts.isIdentifier(value) && isInitializedAt(checker, moduleExports, value, statement);
}

/** Whether reading `name` at `statement` cannot throw: its binding is initialized by then. */
function isInitializedAt(
  checker: ts.TypeChecker,
  moduleExports: ModuleExports,
  name: ts.Identifier,
  statement: ts.Statement,
): boolean {
  const symbol = identifierValueSymbol(checker, name);
  const declaration = symbol?.declarations?.[0];
  if (!declaration) return false;
  if (ts.isNamespaceImport(declaration)) return true;
  if (ts.isImportClause(declaration) || ts.isImportSpecifier(declaration)) {
    const imported = moduleExports.importBinding(declaration);
    if (imported === undefined || !isResolvedBinding(imported)) return false;
    // (#8825) A class is initialized once its module has run, which a module off every import cycle can rely on.
    return (
      ts.isFunctionDeclaration(imported) ||
      (ts.isClassDeclaration(imported) && !moduleExports.mayRunBeforeItsImports(statement.getSourceFile()))
    );
  }
  return (
    declaration.getSourceFile() === statement.getSourceFile() &&
    (ts.isFunctionDeclaration(declaration) ||
      (ts.isVariableDeclaration(declaration) && (declaration.parent.flags & ts.NodeFlags.BlockScoped) === 0) ||
      declaration.getEnd() <= statement.getStart())
  );
}
