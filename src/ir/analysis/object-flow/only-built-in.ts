// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9115) Expressions that can give nothing but one function or object of the language.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import type { KnownTypes } from "./known-types.js";
import type { Known } from "./known.js";

/** The path of the built-in object that the value is, where it can be no other. */
export const onlyBuiltIn = ({ types, open }: Known): string | undefined => {
  const [type, ...others] = types;
  if (open || others.length > 0 || typeof type !== "object" || !type.isBuiltIn) return undefined;
  return typeof type.origin.at === "string" ? type.origin.at : undefined;
};

/**
 * Whether `node` spells the function `path` of the language, as in `Array.from`, by a name that the file does not declare.
 * Reading it has no effect then, so nobody has to.
 */
export function isSpelled(
  node: ts.Expression,
  path: string,
  known: Pick<KnownTypes, "expression" | "declarationOf">,
): boolean {
  if (onlyBuiltIn(known.expression(node)) !== path) return false;
  const [, owner, name] = /^(.*)\.(.*)$/.exec(path) ?? [];
  if (owner === undefined) return api.isIdentifier(node) && node.text === path && !known.declarationOf(node);
  return api.isPropertyAccessExpression(node) && node.name.text === name && isSpelled(node.expression, owner, known);
}
