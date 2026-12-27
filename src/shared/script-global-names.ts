// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9912) A Script whose text stood in a function that ran once (`ir-option/whole-file-function.ts`): its top-level names
 * were that function's own, except those written outside it. Only these are declared in the global scope.
 */
import { ts } from "../ts-api.js";

const globalNames = new WeakMap<ts.SourceFile, ReadonlySet<string>>();

/** The fields of a CommonJS file and its symbol, which TypeScript's public types leave out. */
interface CommonJsFile {
  commonJsModuleIndicator?: ts.Node;
  symbol?: ts.Symbol;
}
type SymbolClass = new (flags: ts.SymbolFlags, name: string) => ts.Symbol;
const { objectAllocator } = ts as unknown as { objectAllocator: { getSymbolConstructor(): SymbolClass } };

/**
 * States that `script`, which nothing has bound yet, declares no other names in the global scope than `names`. To
 * TypeScript it becomes a CommonJS file, whose names are its own, so that `globalThis.a = 1` is not one more declaration
 * of its `a`. The file's symbol has no meaning, so that `exports` finds none. For every other question it stays a Script.
 */
export function declareOnly(script: ts.SourceFile, names: readonly string[]): void {
  globalNames.set(script, new Set(names));
  const symbol = new (objectAllocator.getSymbolConstructor())(ts.SymbolFlags.None, script.fileName);
  symbol.exports = new Map();
  Object.assign(script, { commonJsModuleIndicator: script, symbol } satisfies CommonJsFile);
}

/** Whether the top-level declaration of `name` in `script` is one of the global scope. */
export function isDeclaredGlobally(script: ts.SourceFile, name: string): boolean {
  const names = globalNames.get(script);
  return names === undefined || names.has(name);
}

/** Whether every top-level function of `file` is private to it. A Script with stated names has none outside. */
export const hasPrivateFunctions = (file: ts.SourceFile): boolean => ts.isExternalModule(file) || globalNames.has(file);
