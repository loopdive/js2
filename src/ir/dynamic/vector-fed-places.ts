// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8369) The places that stay on the dynamic carrier although a number vector feeds them.
 *
 * A number out of a realm array is the dynamic value, and so is a local or a function result it goes to, which then
 * holds anything. Out of a vector the number is typed, and would give the place a slot for numbers only. So a place a
 * vector feeds is typed when every value that goes there is a proven number, and otherwise what it is without vectors.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import { type IdentifierWrite, skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { yieldsRight } from "../analysis/carrier-expression.js";
import { everyReturn, someReturnedValue } from "../functions/function-returns.js";
import type { SourceNumberVectors } from "./source-number-vectors.js";

export interface VectorFedPlaces {
  /** A vector feeds the local, and a value stored into it is not a proven number. */
  readonly mixesLocal: (local: ts.VariableDeclaration) => boolean;
  /** A vector feeds the function's result, and not every `return` gives a proven number. */
  readonly mixesResult: (declaration: ts.FunctionDeclaration) => boolean;
}

export function vectorFedPlaces(
  oracle: TypeOracle,
  vectors: SourceNumberVectors,
  otherWrites: (name: ts.Identifier) => readonly IdentifierWrite[] | undefined,
  calleeOf: (call: ts.CallExpression) => ts.FunctionDeclaration | undefined,
): VectorFedPlaces {
  const someStoredValue = (
    { name, initializer }: ts.VariableDeclaration,
    predicate: (value: ts.Expression) => boolean,
  ): boolean =>
    (initializer !== undefined && predicate(initializer)) ||
    (ts.isIdentifier(name) &&
      otherWrites(name)?.some((write) => write.kind === "value" && predicate(write.expr)) === true);

  /** The value may be a number out of a vector, passed on by the places in `seen`. */
  const isFed = (expression: ts.Expression, seen: Set<ts.Declaration>): boolean => {
    const passesOn = (value: ts.Expression): boolean => isFed(value, seen);
    const node = skipOuterExpressions(expression);
    if (vectors.readsNumber(node)) return true;
    if (yieldsRight(node)) return passesOn(node.right);
    if (ts.isConditionalExpression(node)) return passesOn(node.whenTrue) || passesOn(node.whenFalse);
    if (ts.isBinaryExpression(node))
      return OPERAND_OR_SUM.has(node.operatorToken.kind) && (passesOn(node.left) || passesOn(node.right));
    const place = ts.isIdentifier(node)
      ? oracle.variableDeclarationOf(node)
      : ts.isCallExpression(node)
        ? calleeOf(node)
        : undefined;
    if (place === undefined || seen.has(place)) return false;
    seen.add(place);
    return ts.isVariableDeclaration(place)
      ? someStoredValue(place, passesOn)
      : someReturnedValue(place.body!, passesOn);
  };

  return {
    mixesLocal: (local) =>
      someStoredValue(local, (value) => isFed(value, new Set([local]))) && !vectors.onlyHoldsNumbers(local),
    mixesResult: (declaration) =>
      someReturnedValue(declaration.body!, (value) => isFed(value, new Set([declaration]))) &&
      !everyReturn(declaration.body!, (value) => value !== undefined && vectors.isNumber(value)),
  };
}

/** The operators whose value is an operand, or its sum with one: a number out of a realm array stays dynamic there. */
const OPERAND_OR_SUM: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.PlusEqualsToken,
]);
