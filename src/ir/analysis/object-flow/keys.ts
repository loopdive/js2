// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) Which property names a value can spell.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import type { Type } from "./known.js";
import { ANY, INDEX, type Key, SYMBOL } from "./objects.js";

/** The text of `const NAME = "text"`. */
export function textOfConstant({ valueDeclaration: declaration }: ts.Symbol): string | undefined {
  if (!declaration || !api.isVariableDeclaration(declaration) || !api.isIdentifier(declaration.name)) return undefined;
  const { initializer, parent } = declaration;
  const isConstant = (parent.flags & api.NodeFlags.Const) !== 0;
  return isConstant && initializer && api.isStringLiteralLike(initializer) ? initializer.text : undefined;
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
