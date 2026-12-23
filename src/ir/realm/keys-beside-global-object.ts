// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The literal keys code spells beside the global object: `verify(this, "Map")`, `"Map" in globalThis`. */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { planTopLevelThis } from "../functions/this-binding.js";

const topLevelThis = planTopLevelThis();

/** `globalThis`, or a Script's top-level `this`. By its spelling: whether the name is pristine is not asked here. */
function spellsGlobalObject(node: ts.Expression): boolean {
  const object = skipOuterExpressions(node);
  return (ts.isIdentifier(object) && object.text === "globalThis") || topLevelThis(object) === "script";
}

/** The literal operands of `node`, an `in` expression or a call, one of whose operands is the global object. */
export function keysBesideGlobalObject(node: ts.Node): readonly string[] {
  const operands =
    ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InKeyword
      ? [node.left, node.right]
      : ts.isCallExpression(node)
        ? node.arguments
        : [];
  if (!operands.some(spellsGlobalObject)) return [];
  return operands.map(skipOuterExpressions).flatMap((key) => (ts.isStringLiteralLike(key) ? [key.text] : []));
}
