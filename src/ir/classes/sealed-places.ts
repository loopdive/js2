// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8948) The places in some code that the facts about sealed constructors speak of. */
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import { isAdding } from "../analysis/object-flow/operators.js";
import { functionAround } from "./general-uses.js";

export type Access = ts.PropertyAccessExpression | ts.ElementAccessExpression;

export const isAccess = (node: ts.Node): node is Access =>
  api.isPropertyAccessExpression(node) || api.isElementAccessExpression(node);

export interface Places {
  readonly accesses: readonly Access[];
  readonly constructions: readonly ts.NewExpression[];
  readonly literals: readonly ts.ObjectLiteralExpression[];
  readonly calls: readonly ts.CallExpression[];
  /** The operands of `+`. */
  readonly addends: readonly ts.Expression[];
  readonly instanceTests: readonly ts.BinaryExpression[];
  /** The functions that read `new.target`: the constructor's body runs as a call. */
  readonly newTargets: ReadonlySet<ts.Node>;
}

export function placesIn(...codes: readonly ts.Node[]): Places {
  const accesses: Access[] = [];
  const constructions: ts.NewExpression[] = [];
  const literals: ts.ObjectLiteralExpression[] = [];
  const calls: ts.CallExpression[] = [];
  const addends: ts.Expression[] = [];
  const instanceTests: ts.BinaryExpression[] = [];
  const newTargets = new Set<ts.Node>();
  const visit = (node: ts.Node): void => {
    if (isAccess(node)) accesses.push(node);
    else if (api.isNewExpression(node)) constructions.push(node);
    else if (api.isObjectLiteralExpression(node)) literals.push(node);
    else if (api.isCallExpression(node)) calls.push(node);
    else if (api.isBinaryExpression(node) && isAdding(node)) addends.push(node.left, node.right);
    else if (api.isBinaryExpression(node) && node.operatorToken.kind === api.SyntaxKind.InstanceOfKeyword)
      instanceTests.push(node);
    else if (api.isMetaProperty(node) && node.keywordToken === api.SyntaxKind.NewKeyword)
      newTargets.add(functionAround(node)!);
    api.forEachChild(node, visit);
  };
  codes.forEach(visit);
  return { accesses, constructions, literals, calls, addends, instanceTests, newTargets };
}
