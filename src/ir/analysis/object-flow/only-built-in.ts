// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9115) Expressions that can give nothing but one function or object of the language.
import type ts from "typescript";
import { isVarDeclarationList } from "../../../shared/var-declaration-lists.js";
import { ts as api } from "../../../ts-api.js";
import type { KnownTypes } from "./known-types.js";
import type { Known } from "./known.js";

/** The path of the built-in object that the value is, where it can be no other. */
export const onlyBuiltIn = ({ types, open }: Known): string | undefined => {
  const [type, ...others] = types;
  if (open || others.length > 0 || typeof type !== "object" || !type.isBuiltIn || type.isOneOfMany) return undefined;
  const { at } = type.origin;
  return typeof at === "string" ? at : undefined;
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

/** (#9674) The same where `node` can also be a variable that holds nothing else, and whose read cannot throw. */
export function namedBuiltIn(node: ts.Expression, known: KnownTypes): string | undefined {
  const spelled = spelledBuiltIn(node, known);
  if (spelled || !api.isIdentifier(node)) return spelled;
  return isVarOrParameter(known.declarationOf(node)) || known.isInitialized(node)
    ? onlyBuiltIn(known.expression(node))
    : undefined;
}

const isVarOrParameter = (declaration: ts.Declaration | undefined): boolean =>
  declaration !== undefined &&
  (api.isParameter(declaration) ||
    (api.isVariableDeclaration(declaration) &&
      api.isVariableDeclarationList(declaration.parent) &&
      isVarDeclarationList(declaration.parent)));
