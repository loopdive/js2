// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) Which property an access means, by its name or by the type of its key.
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { ts } from "../../../ts-api.js";
import type { Type } from "./known.js";
import { ANY, INDEX, isIndexName, type Key, SYMBOL } from "./objects.js";

export type Access = ts.PropertyAccessExpression | ts.ElementAccessExpression;

/** The property that an access names itself, or undefined for an index or a key that it computes. */
export function spelledKey(node: Access): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  const key = skipOuterExpressions(node.argumentExpression);
  return ts.isStringLiteralLike(key) && !isIndexName(key.text) ? key.text : undefined;
}

/** The text of `const NAME = "text"`. */
export function textOfConstant({ valueDeclaration: declaration }: ts.Symbol): string | undefined {
  if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)) return undefined;
  const { initializer, parent } = declaration;
  const isConstant = (parent.flags & ts.NodeFlags.Const) !== 0;
  return isConstant && initializer && ts.isStringLiteralLike(initializer) ? initializer.text : undefined;
}

/** What a value of `type` spells as a key. */
export function keysOfType(type: Type): readonly Key[] {
  switch (type) {
    case "number":
    case "int32":
      return [INDEX];
    case "symbol":
      return [SYMBOL];
    case "undefined":
    case "null":
      return [type];
    case "boolean":
      return ["true", "false"];
    default:
      return [ANY];
  }
}
