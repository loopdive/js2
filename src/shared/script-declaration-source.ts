// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ts } from "../ts-api.js";

const inputs = new WeakMap<ts.SourceFile, string>();

/** F0 may erase an unused binding, although its enumerable property still exists at Script startup. */
export function retainScriptDeclarationSource(source: ts.SourceFile, text: string): void {
  if (source.text.length !== text.length || (inputs.has(source) && inputs.get(source) !== text))
    throw new Error("Script declarations require one offset-preserving input");
  inputs.set(source, text);
}
export function scriptDeclarationSource(source: ts.SourceFile): string | undefined {
  return inputs.get(source);
}
