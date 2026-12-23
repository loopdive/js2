// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts, forEachChild } from "../../ts-api.js";
import type { CodegenContext } from "../context/types.js";

const escapes = new WeakMap<ts.Node, boolean>();

/**
 * Whether the function that `declaration` names is consumed as a first-class value rather than only invoked through
 * statically visible `f(...)` / `new f(...)` sites.
 *
 * Only then do the visible sites describe every call. Once the function is put in an object, collection, callback
 * argument, or returned value, calls that the source scan cannot see may pass other arguments, and they expect the
 * result that the checker's signature states.
 */
export function bindingEscapesAsValue(
  ctx: CodegenContext,
  declaration: ts.VariableDeclaration | ts.FunctionDeclaration | ts.FunctionExpression,
): boolean {
  const cached = escapes.get(declaration);
  if (cached !== undefined) return cached;
  const escapesAt = (node: ts.Node): boolean => {
    if (
      ts.isIdentifier(node) &&
      node !== declaration.name &&
      ctx.oracle.valueDeclarationOf(node) === declaration &&
      !((ts.isCallExpression(node.parent) || ts.isNewExpression(node.parent)) && node.parent.expression === node)
    ) {
      return true;
    }
    return forEachChild(node, escapesAt) ?? false;
  };
  const result = escapesAt(declaration.getSourceFile());
  escapes.set(declaration, result);
  return result;
}
