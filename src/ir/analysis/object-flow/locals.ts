// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10049) The places of a file that mean one variable or parameter. */
import type ts from "typescript";
import type { IdentifierWrite } from "../../../shared/binding-writes.js";
import { identifierIndex } from "../../../shared/callee-name-index.js";
import { isNonPropertyIdentifier } from "../../../shared/identifier-positions.js";
import { catchParameterIsRedeclared } from "../../../shared/var-declaration-lists.js";
import { ts as api } from "../../../ts-api.js";
import { symbolNamed } from "./name-symbols.js";

export interface Local {
  readonly symbol: ts.Symbol;
  /** All identifiers that mean it. */
  readonly uses: ReadonlySet<ts.Identifier>;
  /** Those that something stores in. The declaration of a parameter, `let` or `const` is not one of them. */
  readonly stores: ReadonlySet<ts.Identifier>;
}

/** `mentions`: the identifiers of each name in the file. `stores`: what stores in each of its variables. */
export class Locals {
  readonly #uses = new Map<string, ReadonlyMap<ts.Symbol, ReadonlySet<ts.Identifier>>>();

  constructor(
    private readonly mentions: ReadonlyMap<string, readonly ts.Identifier[]>,
    private readonly stores: ReadonlyMap<ts.Symbol, readonly IdentifierWrite[]>,
    private readonly checker: ts.TypeChecker,
  ) {}

  /** None where a `var r` in `catch (r)` seems to store in the variable, but stores in the parameter. */
  of(symbol: ts.Symbol): Local | undefined {
    if (symbol.declarations?.some(isOfCatchParameter)) return undefined;
    const uses = this.#usesOf(symbol.name).get(symbol);
    return uses && { symbol, uses, stores: new Set(this.stores.get(symbol)?.map(({ target }) => target)) };
  }

  declaredBy({ name }: ts.NamedDeclaration): Local | undefined {
    const symbol = this.checker.getSymbolAtLocation(name!);
    return symbol && this.of(symbol);
  }

  #usesOf(name: string): ReadonlyMap<ts.Symbol, ReadonlySet<ts.Identifier>> {
    const known = this.#uses.get(name);
    if (known) return known;
    const uses = new Map<ts.Symbol, Set<ts.Identifier>>();
    for (const node of this.mentions.get(name) ?? []) {
      const symbol = isNonPropertyIdentifier(node) ? symbolNamed(this.checker, node) : undefined;
      if (symbol) uses.set(symbol, (uses.get(symbol) ?? new Set()).add(node));
    }
    this.#uses.set(name, uses);
    return uses;
  }
}

/** The variable that `declaration` declares, which nothing but `stores` stores in. */
export function localOf(
  declaration: ts.VariableDeclaration,
  stores: readonly IdentifierWrite[],
  checker: ts.TypeChecker,
): Local | undefined {
  const symbol = checker.getSymbolAtLocation(declaration.name);
  const mentions = identifierIndex(declaration.getSourceFile());
  return symbol && new Locals(mentions, new Map([[symbol, stores]]), checker).of(symbol);
}

const isOfCatchParameter = (declaration: ts.Declaration): boolean =>
  api.isVariableDeclaration(declaration) &&
  !api.isCatchClause(declaration.parent) &&
  api.findAncestor(
    declaration.parent,
    (node) => api.isCatchClause(node) && catchParameterIsRedeclared(node, [declaration]),
  ) !== undefined;
