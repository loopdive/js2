// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9115) Expressions that can give nothing but one function or object of the language.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import { ANY_FUNCTION } from "./built-ins/any-function.js";
import type { KnownTypes } from "./known-types.js";
import type { Known } from "./known.js";

/** The path of the built-in object that the value is, where it can be no other. */
export const onlyBuiltIn = ({ types, open }: Known): string | undefined => {
  const [type, ...others] = types;
  if (open || others.length > 0 || typeof type !== "object" || !type.isBuiltIn) return undefined;
  const { at } = type.origin;
  return typeof at === "string" && !at.endsWith(ANY_FUNCTION) ? at : undefined;
};

/** What says that a name of the program can mean none of the language. */
type Names = Pick<KnownTypes, "expression" | "isDeclaredSomewhere">;

/**
 * The path of the built-in object that `node` spells, as in `Array.from`, by a name that the program declares nowhere.
 * Reading it has no effect then, so nobody has to.
 */
export function spelledBuiltIn(node: ts.Expression, names: Names): string | undefined {
  const path = onlyBuiltIn(names.expression(node));
  const isPath = api.isPropertyAccessExpression(node)
    ? path === `${spelledBuiltIn(node.expression, names)}.${node.name.text}`
    : api.isIdentifier(node) && node.text === path && !names.isDeclaredSomewhere(path);
  return isPath ? path : undefined;
}
