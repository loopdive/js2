// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10049) Tells apart what a local is used for in turn. A minifier gives several variables one name where their uses do
 * not overlap, as in `for (r = 0; r < n; r++) …; r = body.position`: each part has values of its own, and no read of one
 * finds a store of another.
 */
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import type { Local } from "./locals.js";
import { codeAround } from "./start-up.js";
import { START, type Store, storesFound } from "./stores-found.js";

/** Stands for the stores that some read can find together, and for these reads. */
export interface VariablePart {
  readonly symbol: ts.Symbol;
}

export interface VariableParts {
  /** The part that a use of a local belongs to, where the local has several. */
  readonly of: ReadonlyMap<ts.Identifier, VariablePart>;
  /** All parts of such a local. The first is the one with what it holds before any store. */
  readonly all: ReadonlyMap<ts.Symbol, readonly [VariablePart, ...VariablePart[]]>;
}

export const NO_PARTS: VariableParts = { of: new Map(), all: new Map() };

/** `locals`: names that only code which spells them can use. */
export function variableParts(locals: Iterable<Local>): VariableParts {
  const of = new Map<ts.Identifier, VariablePart>();
  const all = new Map<ts.Symbol, readonly [VariablePart, ...VariablePart[]]>();
  for (const local of locals) {
    const { symbol, uses } = local;
    const code = codeOf(local);
    if (!code) continue;
    const groups = new Groups();
    for (const [use, found] of storesFound(code, local).found) for (const store of found) groups.join(use, store);
    const parts = new Map<Store, VariablePart>([[groups.of(START), { symbol }]]);
    for (const use of uses) {
      const group = groups.of(use);
      if (!parts.has(group)) parts.set(group, { symbol });
    }
    const [first, ...others] = parts.values();
    if (others.length === 0) continue;
    for (const use of uses) of.set(use, parts.get(groups.of(use))!);
    all.set(symbol, [first!, ...others]);
  }
  return { of, all };
}

/** The one function that has all uses of a variable or parameter with several stores, if there is one. */
function codeOf({ symbol, uses, stores }: Local): ts.FunctionLikeDeclaration | undefined {
  const declarations = symbol.declarations!;
  if (!declarations.every(isPlain)) return undefined;
  if (new Set([...stores, ...declarations.map(({ name }) => name)]).size < 2) return undefined;
  const [code, ...others] = new Set([...declarations, ...uses].map(codeAround));
  return others.length === 0 && code && api.isFunctionLike(code) ? (code as ts.FunctionLikeDeclaration) : undefined;
}

const isPlain = (node: ts.Declaration): node is ts.VariableDeclaration | ts.ParameterDeclaration =>
  (api.isVariableDeclaration(node) || api.isParameter(node)) && api.isIdentifier(node.name);

/** Stores and reads, joined into groups. */
class Groups {
  readonly #parents = new Map<Store, Store>();

  of(store: Store): Store {
    let group = store;
    for (let parent = this.#parents.get(group); parent !== undefined; parent = this.#parents.get(group)) group = parent;
    return group;
  }

  join(one: Store, other: Store): void {
    const [group, joined] = [this.of(one), this.of(other)];
    if (group !== joined) this.#parents.set(joined, group);
  }
}
