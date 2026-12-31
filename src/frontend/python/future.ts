// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** CPython 3.14 Include/cpython/{code,compile}.h. Mandatory features no
 * longer set bits via an import, but compile() still accepts their flags. */
import type { Statement } from "./syntax.js";

export const BARRY = 0x400000;
export const ANNOTATIONS = 0x1000000;
export const FUTURE_MASK = 0x1fe0000;
export const NESTED = 0x10;
export const FEATURES: ReadonlyMap<string, number> = new Map<string, number>([
  ..."nested_scopes generators division absolute_import with_statement print_function unicode_literals generator_stop"
    .split(" ")
    .map((name) => [name, 0] as const),
  ["barry_as_FLUFL", BARRY],
  ["annotations", ANNOTATIONS],
]);

export function importedFlags(body: readonly Statement[]): number {
  let bits = 0;
  for (const [i, node] of body.entries()) {
    if (!i && node.kind === "expression" && node.value.kind === "str") continue;
    if (node.kind !== "future") break;
    for (const entry of node.names) bits |= FEATURES.get(entry.name)!;
  }
  return bits;
}
