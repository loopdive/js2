// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9912) A Script whose text stood in a function that ran once (`ir-option/whole-file-function.ts`): its top-level names
 * were that function's own, except those written outside it. Only these are declared in the global scope.
 */
import { ts } from "../ts-api.js";

const globalNames = new WeakMap<ts.SourceFile, ReadonlySet<string>>();

/** States that `script` declares no other names in the global scope than `names`. */
export function declareOnly(script: ts.SourceFile, names: readonly string[]): void {
  globalNames.set(script, new Set(names));
}

/** Whether the top-level declaration of `name` in `script` is one of the global scope. */
export function isDeclaredGlobally(script: ts.SourceFile, name: string): boolean {
  const names = globalNames.get(script);
  return names === undefined || names.has(name);
}

/** Whether every top-level function of `file` is private to it. A Script with stated names has none outside. */
export const hasPrivateFunctions = (file: ts.SourceFile): boolean => ts.isExternalModule(file) || globalNames.has(file);
