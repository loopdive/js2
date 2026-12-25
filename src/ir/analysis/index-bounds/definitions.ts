// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9337) Names that stand for the expression they were declared with, as `size` in `const size = width * height`. */
import { forEachChild, ts } from "../../../ts-api.js";
import { enclosingFunction } from "../../functions/function-declaration-values.js";
import { isInside } from "../loop-shape.js";
import type { Quantity } from "./claims.js";
import type { ChangesOf } from "./linear.js";

/** Answers what `name` was declared with, if that still has the value it had then where this `name` is read. */
export function definitions(
  quantityOf: (expression: ts.Expression) => Quantity | undefined,
  changesOf: ChangesOf,
): (name: ts.Expression) => ts.Expression | undefined {
  return (name) => {
    const quantity = ts.isIdentifier(name) ? quantityOf(name) : undefined;
    if (quantity?.kind !== "variable" || !ts.isVariableDeclaration(quantity.declaration)) return undefined;
    const { declaration } = quantity;
    const { parent: list, initializer } = declaration;
    if (!initializer || !(list.flags & ts.NodeFlags.BlockScoped) || changesOf(quantity)?.length !== 1) return undefined;
    // A closure may be called when the operands have changed.
    if (enclosingFunction(name) !== enclosingFunction(declaration)) return undefined;
    const statement = ts.isVariableStatement(list.parent) ? list.parent.parent : list.parent;
    const scope = ts.isCaseOrDefaultClause(statement) ? statement.parent : statement;
    /** What changes an operand in the scope of the name runs before the declaration. */
    const isKept = (node: ts.Node): boolean => {
      if (!ts.isIdentifier(node)) return forEachChild(node, (part) => !isKept(part)) !== true;
      const operand = quantityOf(node);
      const changes = operand && operand !== quantity ? changesOf(operand) : undefined;
      return changes?.some((change) => change.node.pos > declaration.pos && isInside(change.node, scope)) === false;
    };
    return isKept(initializer) ? initializer : undefined;
  };
}
