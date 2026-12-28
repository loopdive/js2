// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9099) Whether a local without an initializer always has a store before it is read. */
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import { isInside } from "../loop-shape.js";
import type { Local } from "./locals.js";
import { START, storesFound } from "./stores-found.js";

/** Nothing ever sees the `undefined` of such a local. */
export function isStoredBeforeRead(declaration: ts.VariableDeclaration, { uses, stores }: Local): boolean {
  const code = api.findAncestor(declaration, api.isFunctionLike) as ts.FunctionLikeDeclaration | undefined;
  if (!code) return false;
  const inside = new Set([...uses].filter((use) => isInside(use, code)));
  const found = [...storesFound(code, { uses: inside, stores })];
  return found.every(([use, each]) => use === declaration.name || !each.has(START));
}
