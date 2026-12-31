// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) Which property names a value can spell.
import type ts from "typescript";
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { ts as api } from "../../../ts-api.js";
import type { Type } from "./known.js";
import { ANY, INDEX, type Key, SYMBOL } from "./objects.js";
import { namesPassed, spelledMethodNames } from "./passed-names.js";

type SymbolOf = (name: ts.Identifier) => ts.Symbol | undefined;

/** The text of `const NAME = "text"`. */
function textOfConstant({ valueDeclaration: declaration }: ts.Symbol): string | undefined {
  if (!declaration || !api.isVariableDeclaration(declaration) || !api.isIdentifier(declaration.name)) return undefined;
  const { initializer, parent } = declaration;
  const isConstant = (parent.flags & api.NodeFlags.Const) !== 0;
  const value = isConstant && initializer && skipOuterExpressions(initializer);
  return value && api.isStringLiteralLike(value) ? value.text : undefined;
}

/**
 * The keys that the source spells with `node`: a text, the name of a constant one, which `symbolOf` follows through
 * imports, or (#9324) the method names that the calls of a function pass. Else none.
 */
export const spelledKeys = (node: ts.Expression, symbolOf: SymbolOf): readonly string[] =>
  constantText(node, symbolOf) ?? spelledMethodNames(node, symbolOf);

/** (#10719) The same with the names that calls pass for any other access. */
export const textsOfKey = (node: ts.Expression, symbolOf: SymbolOf): readonly string[] =>
  constantText(node, symbolOf) ?? namesPassed(node, symbolOf);

function constantText(node: ts.Expression, symbolOf: SymbolOf): readonly string[] | undefined {
  if (api.isStringLiteralLike(node)) return [node.text];
  const symbol = api.isIdentifier(node) ? symbolOf(node) : undefined;
  const text = symbol && textOfConstant(symbol);
  return text === undefined ? undefined : [text];
}

/** What a value of `type` spells as a key. */
export function keysOfType(type: Type): readonly Key[] {
  switch (type) {
    case "number":
    case "int32":
    case "whole":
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
