// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The nodes that open a scope for `var`: a function, and a class static block, whose body runs as one (§15.7.11). */
import { ts } from "../ts-api.js";

/** True for nodes that introduce a new function scope (params + body locals). */
export function isFunctionScopeBoundary(node: ts.Node): node is ts.FunctionLikeDeclaration {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isConstructorDeclaration(node)
  );
}

export type VarScope = ts.FunctionLikeDeclaration | ts.ClassStaticBlockDeclaration;

export const opensVarScope = (node: ts.Node): node is VarScope =>
  isFunctionScopeBoundary(node) || ts.isClassStaticBlockDeclaration(node);

/** The parameters of a scope; a static block has none. */
export const parametersOf = (scope: VarScope): readonly ts.ParameterDeclaration[] =>
  ts.isClassStaticBlockDeclaration(scope) ? [] : scope.parameters;
