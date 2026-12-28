// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Only an opaque family key crosses the lowering boundary. Do not retain ASTs
 * on the resulting IR or share across classes or kinds of accessor. */
import type { IrFunction } from "../core/nodes.js";
import type { ts } from "../../frontend/typescript.js";

const families = new WeakMap<ts.Node, { read: object; write: object }>();
const members = new WeakMap<IrFunction, object>();

function special(api: typeof ts, node: ts.Node): boolean {
  if (
    node.kind === api.SyntaxKind.SuperKeyword ||
    api.isPrivateIdentifier(node) ||
    api.isFunctionLike(node) ||
    api.isClassLike(node) ||
    (api.isIdentifier(node) && (node.text === "eval" || node.text === "arguments"))
  )
    return true;
  return api.forEachChild(node, (child) => special(api, child) || undefined) === true;
}

export function rememberAccessor(api: typeof ts, node: ts.Node, fn: IrFunction): IrFunction {
  if (
    api.isAccessor(node) &&
    api.isClassLike(node.parent) &&
    !fn.sourceUnit &&
    fn.closureSubtype &&
    !node.modifiers?.length &&
    !api.isComputedPropertyName(node.name) &&
    !api.isPrivateIdentifier(node.name) &&
    node.body &&
    !special(api, node.body)
  ) {
    let pair = families.get(node.parent);
    if (!pair) families.set(node.parent, (pair = { read: {}, write: {} }));
    members.set(fn, api.isGetAccessor(node) ? pair.read : pair.write);
  }
  return fn;
}

export const accessorFamily = (fn: IrFunction): object | undefined => members.get(fn);
