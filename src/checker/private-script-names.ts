// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9912) Keeps the private top-level names of a Script (`shared/script-global-names.ts`) out of TypeScript's globals. */
import { ts } from "../ts-api.js";

/** The fields of a CommonJS file, which TypeScript's public types leave out. */
export interface CommonJsFile extends ts.Node {
  readonly commonJsModuleIndicator?: ts.Node;
  readonly symbol?: ts.Symbol;
}

type SymbolClass = new (flags: ts.SymbolFlags, name: string) => ts.Symbol;
const { objectAllocator } = ts as unknown as { objectAllocator: { getSymbolConstructor(): SymbolClass } };

/**
 * Marks `script`, which nothing has bound yet, as a CommonJS file. Its names are its own then, so that `globalThis.a = 1`
 * is not one more declaration of its `a`. For every question but TypeScript's it stays a Script. The file's symbol has no
 * meaning, so that `exports` finds none.
 */
export function hideNamesFromGlobals(script: ts.SourceFile): void {
  const symbol = new (objectAllocator.getSymbolConstructor())(ts.SymbolFlags.None, script.fileName);
  symbol.exports = new Map();
  Object.assign(script, { commonJsModuleIndicator: script, symbol });
}
