// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8986) `if (typeof A.b == "undefined") A.b = {};` at the top of a file, as each part of a namespace starts with it.
// `A.b` is there for all code after it, and where an earlier statement has seen to that, the store never runs.
import type ts from "typescript";
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { typeofComparison } from "../../../shared/typeof-comparison.js";
import { isVarDeclarationList } from "../../../shared/var-declaration-lists.js";
import { ts as api } from "../../../ts-api.js";
import { runsInOrder } from "./start-up.js";
import { canBeFalsy, isPrimitive, type Known, type Type } from "./known.js";

export interface StoreWhereMissing {
  /** The name or the property in the condition. */
  readonly tested: ts.Expression;
  /** The same in the store. */
  readonly target: ts.Expression | ts.BindingName;
  /** Whether the store can run where the condition finds `value`. */
  canRun(value: Known): boolean;
}

export function storeWhereMissing(statement: ts.Node): StoreWhereMissing | undefined {
  if (!api.isIfStatement(statement) || statement.elseStatement || !runsInOrder(statement.parent)) return undefined;
  const test = testOf(skipOuterExpressions(statement.expression));
  const target = targetOf(statement.thenStatement);
  const path = test && pathOf(test.tested);
  return path !== undefined && target && path === pathOf(target) ? { ...test!, target } : undefined;
}

/** `!A.b` or `typeof A.b == "undefined"`. */
function testOf(condition: ts.Expression): Pick<StoreWhereMissing, "tested" | "canRun"> | undefined {
  const isNot = api.isPrefixUnaryExpression(condition) && condition.operator === api.SyntaxKind.ExclamationToken;
  const comparison = typeofComparison(condition);
  const isUndefined = comparison?.tag === "undefined" && !comparison.isNegated;
  if (!isNot && !isUndefined) return undefined;
  const isMissing = (type: Type): boolean => (isNot ? canBeFalsy(type) : type === "undefined") || isOfEngine(type);
  return {
    tested: skipOuterExpressions(isNot ? condition.operand : comparison!.operand),
    canRun: ({ types, open }) => open !== undefined || [...types].some(isMissing),
  };
}

/** An older engine may lack it, as polyfills expect. */
const isOfEngine = (type: Type): boolean => (typeof type === "string" ? !isPrimitive(type) : type.isBuiltIn);

/** Where the only statement of the branch stores. */
function targetOf(branch: ts.Statement): StoreWhereMissing["target"] | undefined {
  const [only, ...others] = api.isBlock(branch) ? branch.statements : [branch];
  if (!only || others.length > 0) return undefined;
  if (api.isVariableStatement(only) && isVarDeclarationList(only.declarationList)) {
    const [declaration, ...more] = only.declarationList.declarations;
    return declaration?.initializer && more.length === 0 ? declaration.name : undefined;
  }
  const store = api.isExpressionStatement(only) ? skipOuterExpressions(only.expression) : undefined;
  return store && api.isBinaryExpression(store) && store.operatorToken.kind === api.SyntaxKind.EqualsToken
    ? skipOuterExpressions(store.left)
    : undefined;
}

/** `A.b.c`, where it consists of names only. `ofThis`: what `this` counts as, which is no name. */
export function pathOf(node: ts.Node, ofThis?: string): string | undefined {
  if (api.isIdentifier(node)) return node.text;
  if (node.kind === api.SyntaxKind.ThisKeyword) return ofThis;
  if (!api.isPropertyAccessExpression(node) || node.questionDotToken) return undefined;
  const above = pathOf(skipOuterExpressions(node.expression), ofThis);
  return above === undefined ? undefined : `${above}.${node.name.text}`;
}
