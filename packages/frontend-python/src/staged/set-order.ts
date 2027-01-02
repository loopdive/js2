// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Reconstruct the pinned WASI CPython set table only for known keys and construction histories. */
import type { Expression, Node } from "../syntax.js";
import type { Evaluator } from "./evaluator.js";
import { pythonHash } from "./number-hash.js";
import type { DictObject, Value } from "./values.js";

type Entry = { value: Value; hash: number };
type Table = (Entry | undefined)[];
type Layout = { size: number; slots: Entry[]; deleted?: boolean };
type Snapshot = { original: readonly Value[]; read: () => Layout };
const layouts = new WeakMap<DictObject, Snapshot>();

/** Size and membership queries need no table. Keep the original values so a
 * later mutation cannot change the layout observed by a copy. */
function remember(set: DictObject, original: readonly Value[], make: () => Layout): void {
  let saved: Layout | undefined;
  layouts.set(set, { original, read: () => (saved ??= make()) });
}

function insert(table: Table, entry: Entry) {
  const mask = table.length - 1;
  let perturb = entry.hash >>> 0;
  let i = perturb & mask;
  for (;;) {
    // set_insert_clean checks the initial bucket and up to nine adjacent ones.
    const end = i + 9 <= mask ? i + 9 : i;
    for (let j = i; j <= end; j++) {
      if (!table[j]) {
        table[j] = entry;
        return;
      }
    }
    perturb >>>= 5;
    i = (i * 5 + 1 + perturb) & mask;
  }
}

function capacity(minimum: number) {
  let size = 8;
  while (size <= minimum) size *= 2;
  return size;
}

function resize(items: Table, minimum: number) {
  const table: Table = new Array(capacity(minimum));
  for (const entry of items) if (entry) insert(table, entry);
  return table;
}

const occupied = (table: Table) => table.filter((item): item is Entry => !!item);

function build(entries: Entry[]) {
  let table: Table = new Array(8);
  let count = 0;
  for (const entry of entries) {
    insert(table, entry);
    if (++count * 5 >= (table.length - 1) * 3) table = resize(table, count * (count > 50000 ? 2 : 4));
  }
  return { size: table.length, slots: occupied(table) };
}

function copied({ size, slots, deleted }: Layout): Layout {
  const minimum = slots.length * 5 >= 7 * 3 ? 2 * slots.length : 0;
  const target = capacity(minimum);
  if (!deleted && target === size) return { size, slots };
  return { size: target, slots: occupied(resize(slots, minimum)) };
}

function constant(node: Expression): boolean {
  return (
    ["int", "bool", "none"].includes(node.kind) ||
    ((node.kind === "negate" || node.kind === "plus" || node.kind === "invert") && constant(node.operand))
  );
}

/** The compiler folds constant displays into a frozenset followed by SET_UPDATE.
 * Above _PY_STACK_USE_GUIDELINE (30) codegen inserts one item at a time instead. */
export function literalOrder(run: Evaluator, set: DictObject, elements: readonly Expression[], at: Node): void {
  if (elements.length < 2 || !elements.every(constant)) return;
  const original = set.inOrder();
  const entries = original.map((value) => ({ value, hash: pythonHash(run, value, at) }));
  const folded = elements.length > 2 && elements.length <= 30;
  remember(set, original, () => {
    const built = build(entries);
    return folded ? copied(built) : built;
  });
}

const ORDERED_KEYS = new Set(["int", "bool", "wide", "none", "str", "bytes", "function", "class"]);

/** Unlike a constant display, set(iterable) inserts one item at a time.
 * Preserve the layout only for inputs whose hashes require no Python calls. */
export function iterableOrder(run: Evaluator, set: DictObject, at: Node): void {
  if (set.cells.size < 2) return;
  const original = set.inOrder();
  if (original.every((v) => v.kind === "str" || v.kind === "bytes")) return;
  if (
    !original.every(
      (v) =>
        (v.kind === "float" && Number.isFinite(v.value)) ||
        (v.kind === "instance" &&
          !v.type.find("__eq__") &&
          !v.type.find("__hash__") &&
          !v.container &&
          !v.tupleValue &&
          !v.scalarValue) ||
        ORDERED_KEYS.has(v.kind),
    )
  )
    return;
  const make = () => build(original.map((value) => ({ value, hash: pythonHash(run, value, at) })));
  // Object identity hashes are allocated in evaluation order.
  if (original.every((value) => value.kind === "int")) remember(set, original, make);
  else {
    const built = make();
    remember(set, original, () => built);
  }
}

function layout(set: DictObject, items: readonly Value[]) {
  const known = layouts.get(set);
  if (
    !set.deletedKey &&
    known &&
    known.original.length === items.length &&
    known.original.every((v, i) => v === items[i])
  )
    return known;
  return undefined;
}

export function copyOrder(source: DictObject, result: DictObject): void {
  if (!layouts.has(source)) return;
  const from = layout(source, source.inOrder());
  if (!from) return;
  // Resolve the source now to avoid chains of deferred copies.
  const table = from.read();
  remember(result, from.original, () => copied(table));
}

export function knownOrder(set: DictObject, items: readonly Value[]): Value[] | undefined {
  return layout(set, items)
    ?.read()
    .slots.map((entry) => entry.value);
}

/** For a much smaller right operand CPython copies the table first and then removes keys. */
export function differenceOrder(left: DictObject, right: DictObject, result: DictObject): void {
  if (!layouts.has(left)) return;
  const entries = layout(left, left.inOrder());
  if (!entries) return;
  const original = result.inOrder();
  const table = entries.read();
  const copyFirst = table.slots.length >> 2 > right.cells.size;
  remember(result, original, () => {
    const kept = new Set(original);
    const retain = (entry: Entry) => kept.has(entry.value);
    if (!copyFirst) return build(table.slots.filter(retain));
    const { size, slots } = copied(table);
    return { size, slots: slots.filter(retain), deleted: original.length < slots.length };
  });
}
