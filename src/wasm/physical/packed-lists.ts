// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10173) For steps on code in columns that give a changed list a new number. What else holds the old list, such as
// another function, keeps it.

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

/**
 * Whether `count` rows from `row` on say the same as those from `other` on, in what is nested in them too. What the
 * program knows about the load of a local is not a part of it.
 */
export function sameCode(code: PackedCode, row: number, other: number, count: number): boolean {
  for (let at = 0; at < count; at++) if (!sameRow(code, row + at, other + at)) return false;
  return true;
}

function sameRow(code: PackedCode, row: number, other: number): boolean {
  if (code.is(row, "local.get")) return code.sameLocal(row, other);
  if (code.op[row] !== code.op[other] || code.first[row] !== code.first[other]) return false;
  if (!code.part(row)) return code.second[row] === code.second[other];
  const others = Array.from(code.nestedIn(other));
  return Array.from(code.nestedIn(row)).every((list, at) => {
    const [start, inner] = [code.start(list), others[at]!];
    const count = code.end(list) - start;
    return count === code.end(inner) - code.start(inner) && sameCode(code, start, code.start(inner), count);
  });
}
