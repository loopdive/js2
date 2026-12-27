// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9554) The types that the object flow (`object-flow/known-types.ts`) finds in a JavaScript file, where the
 * compiler asked TypeScript's inference before (`checker/flow-checker.ts`).
 */
import type { FoundType, FoundTypes } from "../../shared/found-types.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { yieldsOperandOrSum, yieldsRight } from "../analysis/carrier-expression.js";
import { onlyBuiltIn } from "../analysis/object-flow/array-uses.js";
import { isNumber, isPrimitive, type Known, type Type } from "../analysis/object-flow/known.js";
import { type Assumptions, type KnownTypes, knownTypesInTime } from "../analysis/object-flow/known-types.js";
import { isFunction } from "../analysis/object-flow/source-index.js";
import { isToNumericOperation } from "../analysis/operand-admissibility.js";
import { remembered } from "../dynamic/remembered-answers.js";
import { isDeclaredNumber } from "./number-parameters.js";

/** The flow over a file whose proven parameters are declared. `checker` answers what names mean. */
export const declaredFlow = (
  source: ts.SourceFile,
  checker: ts.TypeChecker,
  assumptions: Pick<Assumptions, "isScript" | "guardsKeys">,
): KnownTypes | undefined => knownTypesInTime(source, checker, { ...assumptions, proven: annotatedPrimitive });

const NOTHING_FOUND: FoundTypes = {
  ofValue: numbersByOperator(() => undefined),
  ofDeclaration: () => undefined,
  ofResult: () => undefined,
};

export function foundTypes(flow: KnownTypes | undefined): FoundTypes {
  if (!flow) return NOTHING_FOUND;
  const known = new Map<ts.Declaration, boolean>();
  /** Whether the variable starts with a value, or with an undefined that its user asks for (`isValueOrMissing`). */
  const startsWithValue = (declaration: ts.Declaration | undefined): boolean => {
    if (!declaration || !ts.isVariableDeclaration(declaration)) return false;
    // Each value that the loop gets in turn, one of which may be undefined, as a missing element is.
    if (ts.isForOfStatement(declaration.parent.parent)) return true;
    if (!declaration.initializer) return false;
    const answer = known.get(declaration);
    if (answer !== undefined) return answer;
    // A variable that starts with itself starts as undefined.
    known.set(declaration, false);
    const starts = isValueOrMissing(declaration.initializer);
    known.set(declaration, starts);
    return starts;
  };
  /** Whether each undefined that the expression gives stands for a missing element: who uses the value asks for that itself. */
  const isValueOrMissing = (expression: ts.Expression): boolean => {
    const node = skipOuterExpressions(expression);
    if (ts.isElementAccessExpression(node) || takesElement(node, flow) || !flow.expression(node).types.has("undefined"))
      return true;
    if (ts.isConditionalExpression(node)) return isValueOrMissing(node.whenTrue) && isValueOrMissing(node.whenFalse);
    return ts.isIdentifier(node) && startsWithValue(flow.declarationOf(node));
  };
  return {
    ofValue: numbersByOperator((node) => oneType(flow.expression(node), isValueOrMissing(node))),
    ofDeclaration: (declaration) => oneType(flow.declared(declaration), startsWithValue(declaration)),
    ofResult: (fn) => (isFunction(fn) ? oneType(flow.declared(fn), false) : undefined),
  };
}

/**
 * What `found` answers, and where it finds no single type, what the operators show. A numeric operator over values that
 * may be anything gives a number, as in TypeScript's inference: whoever builds it asks whether it may be a BigInt
 * (`mayAnswerBigInt`).
 */
function numbersByOperator(found: FoundTypes["ofValue"]): FoundTypes["ofValue"] {
  const ofValue = remembered((expression: ts.Expression): FoundType | undefined => {
    const type = found(expression);
    if (type) return type;
    const node = skipOuterExpressions(expression);
    if (isToNumericOperation(node)) return "number";
    if (yieldsRight(node)) return ofValue(node.right);
    const answers = ts.isConditionalExpression(node)
      ? [node.whenTrue, node.whenFalse]
      : yieldsOperandOrSum(node)
        ? [node.left, node.right]
        : [];
    return answers.length > 0 && answers.every((answer) => ofValue(answer) === "number") ? "number" : undefined;
  });
  return ofValue;
}

/** Whether an array, of whatever type, gives up its last or first element, or undefined where it has none. */
const takesElement = (node: ts.Expression, flow: KnownTypes): boolean =>
  ts.isCallExpression(node) &&
  ["Array.prototype.pop", "Array.prototype.shift"].includes(onlyBuiltIn(flow.expression(node.expression)) ?? "");

/** The one type of the value, apart from an `undefined` that its user asks for (`orUndefined`). */
function oneType({ types, open }: Known, orUndefined: boolean): FoundType | undefined {
  if (open) return undefined;
  const found = new Set([...types].map(foundType));
  if (orUndefined && found.size > 1) found.delete("undefined");
  const [type, ...others] = found;
  return others.length === 0 ? type : undefined;
}

function foundType(type: Type): FoundType | undefined {
  if (isNumber(type)) return "number";
  if (isPrimitive(type)) return type === "symbol" ? undefined : (type as Exclude<FoundType, "function" | "object">);
  // A String object is iterated and joined as a string is, which "object" would deny.
  if (type.name === "String") return undefined;
  return type.name === "Function" ? "function" : "object";
}

/** The type of a parameter that the compiler proved for every call (`proven-types.ts`) and declared. */
function annotatedPrimitive(node: ts.Node): string | undefined {
  if (!ts.isParameter(node)) return undefined;
  if (isDeclaredNumber(node)) return "number";
  return node.type?.kind === ts.SyntaxKind.StringKeyword ? "string" : undefined;
}
