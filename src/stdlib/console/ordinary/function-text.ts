// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7172) `../function-text.ts` for the ordinary pipeline, where nothing tells a class from a function. */
export function functionText(value: Function, _name: string | null, _tag: string): string {
  return value.name === "" ? "[Function (anonymous)]" : `[Function: ${value.name}]`;
}
