// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10049) The places of a file that mean one variable or parameter. */
import type ts from "typescript";
import type { IdentifierWrite } from "../../../shared/binding-writes.js";
import { identifierIndex } from "../../../shared/callee-name-index.js";
import { isNonPropertyIdentifier } from "../../../shared/identifier-positions.js";
import { perChecker } from "../../../shared/per-checker.js";
import { catchParameterIsRedeclared } from "../../../shared/var-declaration-lists.js";
import { ts as api } from "../../../ts-api.js";
import { remembered } from "../../dynamic/remembered-answers.js";
import { symbolNamed } from "./name-symbols.js";

export interface Local {
  readonly symbol: ts.Symbol;
  /** All identifiers that mean it. */
  readonly uses: ReadonlySet<ts.Identifier>;
  /** Those that something stores in. The declaration of a parameter, `let` or `const` is not one of them. */
  readonly stores: ReadonlySet<ts.Identifier>;
}

/** Which identifiers of a file mean each variable of a name, found once per name: a name can have a use in every line. */
const usesByName = perChecker((checker, file: ts.SourceFile) => {
  const mentions = identifierIndex(file);
  return remembered((name: string): ReadonlyMap<ts.Symbol, ReadonlySet<ts.Identifier>> => {
    const uses = new Map<ts.Symbol, Set<ts.Identifier>>();
    for (const node of mentions.get(name) ?? []) {
      const symbol = isNonPropertyIdentifier(node) ? symbolNamed(checker, node) : undefined;
      if (symbol) uses.set(symbol, (uses.get(symbol) ?? new Set()).add(node));
    }
    return uses;
  });
});

/**
 * The places in `file` that mean `symbol`, which nothing but `stores` stores in. None where a `var r` in `catch (r)`
 * seems to store in the variable, but stores in the parameter.
 */
export function localOf(
  symbol: ts.Symbol,
  file: ts.SourceFile,
  stores: readonly IdentifierWrite[] | undefined,
  checker: ts.TypeChecker,
): Local | undefined {
  if (symbol.declarations?.some(isOfCatchParameter)) return undefined;
  const uses = usesByName(checker, file)(symbol.name).get(symbol);
  return uses && { symbol, uses, stores: new Set(stores?.map(({ target }) => target)) };
}

const isOfCatchParameter = (declaration: ts.Declaration): boolean =>
  api.isVariableDeclaration(declaration) &&
  !api.isCatchClause(declaration.parent) &&
  api.findAncestor(
    declaration.parent,
    (node) => api.isCatchClause(node) && catchParameterIsRedeclared(node, [declaration]),
  ) !== undefined;
