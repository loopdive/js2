// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10173) For steps on code in columns that give a changed list a new number. What else holds the old list, such as
// another function, keeps it.

import type { SourcePos } from "../model/instructions.js";
import type { CodeEntry, PackedCode } from "./packed-code.js";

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

/**
 * Whether `list` can read the value that `local` has before it. A nested write cannot initialize a sibling or enclosing
 * continuation. A straight-line write kills the incoming value on every following path.
 */
export function readsIncoming(code: PackedCode, list: number, local: number): boolean {
  const pending = new Set([list]);
  for (const inner of pending)
    for (let row = code.start(inner); row < code.end(inner); row++) {
      if (code.isLocalAccess(row) && code.word(row, 0) === local) {
        if (code.is(row, "local.get")) return true;
        break;
      }
      for (const nested of code.nestedIn(row)) pending.add(nested);
    }
  return false;
}

/** The place that a call standing for the code of `list` comes from. */
export function firstPosition(code: PackedCode, list: number): SourcePos | undefined {
  let position: SourcePos | undefined;
  code.walk(list, (row) => void (position ??= code.position(row)));
  return position;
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
