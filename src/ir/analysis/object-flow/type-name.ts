// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839) The types a value can have, as TypeScript writes them.
import { type Known, isNullish, isNumber, map } from "./known.js";

/** Null and undefined come last. An int32 is a number like any other. */
export function typeName(known: Known): string {
  const { types } = withoutInt32(known);
  const isLast = (name: string): number => Number(isNullish(name));
  return [...new Set([...types].map((type) => (typeof type === "string" ? type : type.name)))]
    .sort((a, b) => isLast(a) - isLast(b) || (a < b ? -1 : 1))
    .join(" | ");
}

export const withoutInt32 = (known: Known): Known => map(known, (type) => (isNumber(type) ? "number" : type));
