// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { WELL_KNOWN_SYMBOL_IDS } from "./well-known-symbols.js";

/** The catalog id of RegExp.prototype's method under the well-known symbol `name`. */
export const regexpSymbolMethodId = (name: string): string => `%RegExp.prototype[@@${name}]%`;

const method = <Name extends "split" | "match" | "search" | "replace" | "matchAll">(
  name: Name,
  length: number,
  operations: readonly string[],
) => ({
  name,
  length,
  operations,
  id: regexpSymbolMethodId(name),
  /** The catalog key of the property that holds it. */
  key: `Symbol.${name}` as const,
  symbol: WELL_KNOWN_SYMBOL_IDS[name],
});

/**
 * §22.2.6: the methods RegExp.prototype holds under a well-known symbol, each with its `length` and audit
 * operations. A new method's selector is appended to `NATIVE_INTRINSIC_SELECTORS` on its own line, so that no selector
 * moves.
 */
export const REGEXP_SYMBOL_METHODS = [
  method("split", 2, ["SpeciesConstructor", "RegExpExec"]),
  method("match", 1, ["RegExpExec", "AdvanceStringIndex"]),
  method("search", 1, ["RegExpExec", "SameValue"]),
  method("replace", 2, ["RegExpExec", "AdvanceStringIndex", "GetSubstitution"]),
  method("matchAll", 1, ["SpeciesConstructor", "Construct", "CreateRegExpStringIterator"]),
] as const;
export type RegExpSymbolMethod = (typeof REGEXP_SYMBOL_METHODS)[number];
