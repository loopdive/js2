// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9099) Whether a local always has a store before it is read. */
import type ts from "typescript";
import { runsAfterDefinition } from "../../../shared/class-syntax.js";
import { isDescendantOf } from "../../../shared/identifier-positions.js";
import { ts as api } from "../../../ts-api.js";
import { isInside } from "../loop-shape.js";
import type { Local } from "./locals.js";
import { START, type Stores, type StoresFound, storesFound } from "./stores-found.js";

/** Nothing ever sees the `undefined` of such a local. */
export function isStoredBeforeRead(declaration: ts.VariableDeclaration, local: Local): boolean {
  const { name, initializer } = declaration;
  // `let r;` stores undefined.
  const isUnset = (each: Stores): boolean => each.has(START) || (!initializer && each.has(name as ts.Identifier));
  const walk = storesAround(declaration, local);
  return walk !== undefined && [...walk.found].every(([use, each]) => use === name || !isUnset(each));
}

/** A declaration that binds one lexical name. */
export type LexicalDeclaration = (ts.VariableDeclaration | ts.BindingElement | ts.ClassDeclaration) & {
  readonly name: ts.Identifier;
};

/**
 * (#10808) Whether no use of the `let`, `const` or class can throw because its declaration has not run yet. Not for a
 * class whose name gets another value: its own code still means the class then.
 */
export function isOnlyUsedBehind(declaration: LexicalDeclaration, local: Local): boolean {
  const { name } = declaration;
  if (api.isClassDeclaration(declaration) && local.stores.size > 0) return false;
  // The code of a class always finds its name.
  const isOwn = (use: ts.Identifier): boolean =>
    use !== name &&
    api.isClassDeclaration(declaration) &&
    isDescendantOf(use, declaration) &&
    runsAfterDefinition(use, declaration);
  const uses = new Set([...local.uses].filter((use) => !isOwn(use)));
  const walk = storesAround(declaration, { uses, stores: local.stores });
  return (
    walk !== undefined && [...walk.found, ...walk.replaced].every(([use, each]) => use === name || !each.has(START))
  );
}

/** What the uses find in the function around the declaration. */
function storesAround(declaration: ts.Node, { uses, stores }: Pick<Local, "uses" | "stores">): StoresFound | undefined {
  const code = api.findAncestor(declaration, api.isFunctionLike) as ts.FunctionLikeDeclaration | undefined;
  return code && storesFound(code, { uses: new Set([...uses].filter((use) => isInside(use, code))), stores });
}
