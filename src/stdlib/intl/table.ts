// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8843 — the tables of ./locale-data.ts. A table is one text, because a compiled program pays more for an object with a
// property for each entry. Keys with the same value stand together: `,key,key,=value;`.
import { sliceText } from "../temporal/intrinsics.js";
import { positionOf } from "./intrinsics.js";

/** The value of `key` in `table`, or the empty text. */
export function lookup(table: string, key: string): string {
  const position = positionOf(table, `,${key},`, 0);
  if (position < 0) return "";
  const start = positionOf(table, "=", position) + 1;
  return sliceText(table, start, positionOf(table, ";", start));
}
