// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A host may supply a module's source object separately from its evaluation module.
 * The provider initializes only the source object. Importing it never evaluates the underlying module. */
export const SOURCE_BINDING = "moduleSource";
const SUFFIX = "?js2-module-source.js";
export const sourceProvider = (specifier: string): string => specifier + SUFFIX;
export function providedSpecifier(file: string): string | undefined {
  return file.endsWith(SUFFIX) ? file.slice(file.lastIndexOf("/") + 1, -SUFFIX.length) : undefined;
}
