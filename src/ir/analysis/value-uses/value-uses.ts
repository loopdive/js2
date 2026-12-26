// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) What the code does with a value of which nothing is known: who multiplies it wants a number, and who reads its
// `name` wants an object that has one.

import type { TypedArrayName } from "../../../shared/contracts/value-bridge-abi.js";

export type Kind = "number" | "string" | "boolean" | "array" | "function" | "object" | "date" | TypedArrayName;

/** `sequence`: a text or a list, which have a length and an index in common. */
export type LikelyKind = Kind | "sequence";

export interface ValueUses {
  /** What only values of the kind allow, or what a comparison with one shows. */
  readonly certain: Set<Kind>;
  /** What works with other values too, but is usual for the kind. */
  readonly likely: Set<LikelyKind>;
  /** The same value elsewhere. */
  readonly same: Set<ValueUses>;
  readonly properties: Map<string, ValueUses>;
  /** The functions that a call hands to the value, by their parameters. */
  readonly callbacks: { readonly position: number; readonly parameters: readonly ValueUses[] }[];
  /** Of a list, or what an object holds under keys that are not spelled. */
  elements?: ValueUses;
  /** Whether the code takes the value apart into bits, or puts it together from bits, as it does with a byte. */
  isBits?: boolean;
  result?: ValueUses;
}

export const noUses = (): ValueUses => ({
  certain: new Set(),
  likely: new Set(),
  same: new Set(),
  properties: new Map(),
  callbacks: [],
});

export function propertyOf(uses: ValueUses, name: string): ValueUses {
  const property = uses.properties.get(name) ?? noUses();
  uses.properties.set(name, property);
  return property;
}

export const elementsOf = (uses: ValueUses): ValueUses => (uses.elements ??= noUses());
export const resultOf = (uses: ValueUses): ValueUses => (uses.result ??= noUses());
