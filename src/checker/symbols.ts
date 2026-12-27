// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../ts-api.js";

const { SymbolObject } = ts as unknown as {
  readonly SymbolObject: new (flags: ts.SymbolFlags, name: string) => ts.Symbol;
};

/** A symbol of the class that the binder makes its own of, which TypeScript's public types leave out. */
export const newSymbol = (flags: ts.SymbolFlags, name: string): ts.Symbol => new SymbolObject(flags, name);

export const symbolOf = (node: ts.Node): ts.Symbol | undefined => (node as { readonly symbol?: ts.Symbol }).symbol;
export const isDeclared = (node: ts.Node): boolean => node.getSourceFile().isDeclarationFile;
