// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9019) The property reads, method calls and method parameters whose declared `number` or `boolean` the option
 * `trustTypes` believes: TypeScript's own checks vouch for them, and nothing the source marks as unsure reaches them
 * (`sound-values.ts`). Such a read is converted to its type, which shows the type to the compiler and changes nothing
 * about a value that has it. So a program whose types do not hold may get a wrong answer, never a wrong memory access.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import { hasDynamicScope, outermostParenthesized } from "../../shared/binding-writes.js";
import { forEachChild, ts } from "../../ts-api.js";
import { isBitwiseOperator, isNumericArithmeticOperator } from "../analysis/operand-admissibility.js";
import { callsInSight } from "../functions/calls-in-sight.js";
import { pristineBuiltinGlobal } from "../realm/builtin-global-binding.js";
import { passedValues } from "./program-calls.js";
import { programStores } from "./program-stores.js";
import { soundValues } from "./sound-values.js";

export type ConvertedMembers = ReadonlyMap<ts.Expression, "number" | "boolean">;

export function trustedMembers(
  program: ts.Program,
  sources: readonly ts.SourceFile[],
  oracle: TypeOracle,
): ConvertedMembers {
  const checker = program.getTypeChecker();
  const converted = new Map<ts.Expression, "number" | "boolean">();
  const stores = sources.some(hasDynamicScope) ? undefined : programStores(sources);
  if (!stores) return converted;
  const typescript = sources.filter((source) => (source.flags & ts.NodeFlags.JavaScriptFile) === 0);
  const accepted = new Set(typescript.filter((source) => isAccepted(program, source)));
  const primitiveOf = soundValues({
    checker,
    oracle,
    stores,
    passed: passedValues(sources, oracle, stores, callsInSight(checker, sources)),
    isBuiltin: pristineBuiltinGlobal(checker, sources),
    isChecked: (source) => accepted.has(source),
  });
  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node)) return;
    if (ts.isExpression(node) && isMemberValue(node, oracle) && isShownTo(node)) {
      const type = primitiveOf(node);
      if (type === "number" || type === "boolean") converted.set(node, type);
    }
    forEachChild(node, visit);
  };
  typescript.forEach((source) => visit(source));
  return converted;
}

/** TypeScript has checked the file, without a comment that silences it, and found nothing. */
function isAccepted(program: ts.Program, source: ts.SourceFile): boolean {
  const { checkJsDirective, commentDirectives } = source as ts.SourceFile & {
    readonly checkJsDirective?: unknown;
    readonly commentDirectives?: readonly unknown[];
  };
  return !checkJsDirective && !commentDirectives?.length && program.getSemanticDiagnostics(source).length === 0;
}

/** The parameters of plain functions have a proof of their own (`number-parameters.ts`, `trusted-annotations.ts`). */
function isMemberValue(value: ts.Expression, oracle: TypeOracle): boolean {
  if (ts.isPropertyAccessExpression(value)) return true;
  if (ts.isCallExpression(value)) return ts.isPropertyAccessExpression(value.expression);
  const declaration = ts.isIdentifier(value) ? oracle.aliasedValueDeclarationOf(value) : undefined;
  return declaration !== undefined && ts.isParameter(declaration) && ts.isClassElement(declaration.parent);
}

const COMPARED: ReadonlySet<ts.SyntaxKind> = new Set([
  ...[ts.SyntaxKind.PlusToken, ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken],
  ...[ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken],
  ...[ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.GreaterThanEqualsToken],
]);

/** The user of `node` is faster or simpler for a value whose type it knows. */
function isShownTo(node: ts.Expression): boolean {
  const value = outermostParenthesized(node);
  const { parent } = value;
  if (ts.isConditionalExpression(parent)) return parent.condition !== value && isShownTo(parent);
  if (ts.isBinaryExpression(parent)) {
    const { kind } = parent.operatorToken;
    if (kind === ts.SyntaxKind.EqualsToken) return parent.right === value && ts.isIdentifier(parent.left);
    return COMPARED.has(kind) || isNumericArithmeticOperator(kind) || isBitwiseOperator(kind);
  }
  if (ts.isVariableDeclaration(parent)) return parent.initializer === value && ts.isIdentifier(parent.name);
  if (ts.isReturnStatement(parent)) return true;
  return ts.isCallExpression(parent) && ts.isIdentifier(parent.expression) && parent.expression !== value;
}
