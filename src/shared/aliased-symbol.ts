// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../ts-api.js";

/** `symbol`, resolved through an import or export alias; `undefined` when the alias does not resolve. */
export function aliasedSymbol(checker: ts.TypeChecker, symbol: ts.Symbol): ts.Symbol | undefined {
  if ((symbol.flags & ts.SymbolFlags.Alias) === 0) return symbol;
  try {
    return checker.getAliasedSymbol(symbol);
  } catch {
    return undefined;
  }
}

/** The symbol `node` names, resolved as {@link aliasedSymbol} does. */
export function aliasedSymbolAt(checker: ts.TypeChecker, node: ts.Node): ts.Symbol | undefined {
  const symbol = checker.getSymbolAtLocation(node);
  return symbol && aliasedSymbol(checker, symbol);
}

/** The exports of `module`, also those through `export * from`, that lead to a value: each with what declares it. */
export function exportedValues(
  checker: ts.TypeChecker,
  module: ts.Symbol | undefined,
): readonly (readonly [ts.Symbol, ts.Declaration])[] {
  return (module ? checker.getExportsOfModule(module) : []).flatMap((exported) => {
    const declaration = aliasedSymbol(checker, exported)?.valueDeclaration;
    return declaration ? [[exported, declaration] as const] : [];
  });
}
