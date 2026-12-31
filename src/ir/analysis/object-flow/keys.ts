// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) Which property names a value can spell.
import type ts from "typescript";
import { outermostParenthesized, skipOuterExpressions } from "../../../shared/binding-writes.js";
import { isOperandUse } from "../../../shared/intrinsic-prototype-writes.js";
import { ts as api } from "../../../ts-api.js";
import type { Type } from "./known.js";
import { ANY, INDEX, type Key, SYMBOL } from "./objects.js";
import { spelledMethodNames } from "./passed-names.js";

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
export function spelledKeys(
  node: ts.Expression,
  symbolOf: (name: ts.Identifier) => ts.Symbol | undefined,
): readonly string[] {
  if (api.isStringLiteralLike(node)) return [node.text];
  const symbol = api.isIdentifier(node) ? symbolOf(node) : undefined;
  const text = symbol && textOfConstant(symbol);
  return text === undefined ? spelledMethodNames(node, symbolOf) : [text];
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

/** The keys that lead from an ordinary object to one of the language. */
const LEADING_KEYS = ["__proto__", "constructor"] as const;
export type LeadingKey = (typeof LEADING_KEYS)[number];
/** (#10163) What can make one of them a key that the file does not spell in the access. */
export type KeySource = "text" | "JSON text";

/** (#9943) Those that the text can be later, itself or as a JSON text, where it is not only compared or spells one here. */
export function leadingKeysIn(
  text: ts.StringLiteralLike,
): { readonly keys: readonly LeadingKey[]; readonly source: KeySource } | undefined {
  const isKey = (LEADING_KEYS as readonly string[]).includes(text.text);
  const keys = isKey ? [text.text as LeadingKey] : LEADING_KEYS.filter((key) => text.text.includes(`"${key}"`));
  if (keys.length === 0) return undefined;
  const { parent } = outermostParenthesized(text);
  const isUsedHere = isOperandUse(parent) || api.isCaseClause(parent) || api.isElementAccessExpression(parent);
  return isUsedHere ? undefined : { keys, source: isKey ? "text" : "JSON text" };
}
