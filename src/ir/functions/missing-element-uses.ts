// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8968) Whether a function can tell a missing element from the number NaN in a parameter. `number-parameters.ts` asks
 * before the program has its types; `number-consumers.ts` asks the like of one value of the typed program.
 */
import { isNumericCompoundAssignment, outermostParenthesized } from "../../shared/binding-writes.js";
import { forEachChild, ts } from "../../ts-api.js";
import { isCondition, isDiscardedValue } from "../analysis/i32-slots.js";
import type { FixpointQuestions } from "../analysis/least-fixpoint.js";
import { isNumericReaderOperator } from "../analysis/operand-admissibility.js";
import type { CallsInSight, NamedFunction } from "./calls-in-sight.js";

export const SUMS: ReadonlySet<ts.SyntaxKind> = new Set([ts.SyntaxKind.PlusToken, ts.SyntaxKind.PlusEqualsToken]);

export interface MissingElementProgram {
  readonly solved: FixpointQuestions;
  readonly calls: CallsInSight;
  readonly declarationOf: (name: ts.Identifier) => ts.Declaration | undefined;
  /** A call of the built-in `Math`, which applies ToNumber to each argument. */
  readonly isMathCall: (call: ts.CallExpression) => boolean;
  readonly isNumberOrMissing: (value: ts.Expression) => boolean;
  /** (#9091) The store into the element applies ToNumber. */
  readonly storesNumber: (target: ts.Expression) => boolean;
  readonly isNumberParameter: (parameter: ts.ParameterDeclaration) => boolean;
}

/** Some use of the parameter tells `undefined` from NaN: it does more than apply ToNumber to it, or ask its truth. */
export function missingShown(program: MissingElementProgram): (parameter: ts.ParameterDeclaration) => boolean {
  const { solved, calls, declarationOf, isMathCall, isNumberOrMissing, storesNumber, isNumberParameter } = program;
  const showsMissing = solved((parameter: ts.ParameterDeclaration): boolean => {
    const shows = (node: ts.Node): boolean =>
      ts.isIdentifier(node) && node !== parameter.name && declarationOf(node) === parameter
        ? !isConverted(node)
        : forEachChild(node, shows) === true;
    // Another parameter's default is a use as well.
    return shows(parameter.parent);
  });
  const isConverted = (name: ts.Identifier): boolean => {
    const use = outermostParenthesized(name);
    const user = use.parent;
    if (ts.isPrefixUnaryExpression(user) || ts.isPostfixUnaryExpression(user) || isCondition(use)) return true;
    if (ts.isCallExpression(user)) return isConvertedArgument(user, use);
    if (!ts.isBinaryExpression(user)) return false;
    const { kind } = user.operatorToken;
    if (kind === ts.SyntaxKind.EqualsToken)
      return user.left === use || (isDiscardedValue(user) && storesNumber(user.left));
    if (SUMS.has(kind)) return isNumberOrMissing(user.left === use ? user.right : user.left);
    return isNumericReaderOperator(kind) || isNumericCompoundAssignment(kind);
  };
  const isConvertedArgument = (call: ts.CallExpression, argument: ts.Expression): boolean => {
    if (isMathCall(call)) return true;
    const callee = ts.isIdentifier(call.expression) ? declarationOf(call.expression) : undefined;
    if (!callee || !calls.has(callee)) return false;
    const taker = (callee as NamedFunction).parameters[call.arguments.indexOf(argument)];
    // Such a parameter has no call that spreads an array.
    return taker !== undefined && isNumberParameter(taker) && !showsMissing(taker);
  };
  return showsMissing;
}
