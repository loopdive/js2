// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10173) For steps on code in columns that give a changed list a new number. What else holds the old list, such as
// another function, keeps it.

import type { CodeEntry, PackedCode, PackedStorage } from "./packed-code.js";
import { physicalFunctionIndex } from "./validate-module.js";

/** The function that a plain call in a row leads to, also through a stable handle. */
export const calleeIn =
  (mod: PackedStorage) =>
  (row: number): number | undefined => {
    const callee = mod.code.callee(row);
    return callee === undefined ? undefined : physicalFunctionIndex(mod, callee);
  };

export function writtenLocal(code: PackedCode, row: number): number | undefined {
  const op = code.name(row);
  return op === "local.set" || op === "local.tee" ? code.word(row, 0) : undefined;
}
export const accessedLocal = (code: PackedCode, row: number): number | undefined =>
  code.is(row, "local.get") ? code.word(row, 0) : writtenLocal(code, row);

/** Tells the locals that a list and what is nested in it write. It remembers them: the lists it is asked for stay. */
export function localsWrittenIn(code: PackedCode): (list: number) => readonly number[] {
  const known = new Map<number, readonly number[]>();
  return (list) => {
    let locals = known.get(list);
    if (!locals) {
      const found = new Set<number>();
      code.walk(list, (row) => {
        const local = writtenLocal(code, row);
        if (local !== undefined) found.add(local);
      });
      known.set(list, (locals = [...found]));
    }
    return locals;
  };
}

/** The rows from `from` to in front of `end`. */
export const rowsBetween = (from: number, end: number): number[] =>
  Array.from({ length: end - from }, (_, at) => from + at);

/** `list` where `entries` are its rows, or else a new list of them. */
export function listOf(code: PackedCode, list: number, entries: readonly CodeEntry[]): number {
  const start = code.start(list);
  const isSame = entries.length === code.end(list) - start && entries.every((entry, at) => entry === start + at);
  return isSame ? list : code.add(entries);
}

/** `row` with what `replace` answers for each list nested in it. */
export function withNested(code: PackedCode, row: number, replace: (list: number, at: number) => number): CodeEntry {
  const before = Array.from(code.nestedIn(row));
  const nested = before.map(replace);
  return nested.every((list, at) => list === before[at]) ? row : { of: row, nested };
}

/**
 * Rewrites a list and those nested in it, the inner ones first. `change` answers what a list consists of then; `child`
 * tells it what became of a nested one. It is only asked about lists with a `sought` row at any depth.
 */
export function listRewriter(
  code: PackedCode,
  sought: (row: number) => boolean,
  change: (list: number, child: (list: number) => number) => readonly CodeEntry[],
): (root: number) => number {
  const concerns = code.holding(sought);
  const rewritten = new Map<number, number>();
  const child = (list: number) => rewritten.get(list) ?? list;
  return (root) => {
    if (!concerns(root)) return root;
    for (const list of code.innerFirst(root))
      if (!rewritten.has(list) && concerns(list)) rewritten.set(list, listOf(code, list, change(list, child)));
    return child(root);
  };
}
