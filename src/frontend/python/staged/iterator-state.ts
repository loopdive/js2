// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The iterator protocols share the live cursor used by next(), including after rollback. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { requireBuiltin } from "./builtin-namespace.js";
import { raise } from "./errors.js";
import { raiseInstance } from "./exceptions.js";
import { enumerateReduction } from "./enumeration.js";
import { itemOf } from "./items.js";
import type { Evaluator } from "./evaluator.js";
import { indexOf, ssize } from "./indices.js";
import { LongRangeCursor } from "./ranges.js";
import { integer } from "./wide-integers.js";
import { lengthOf } from "./operators.js";
import {
  type Builtin,
  Cells,
  int,
  type IteratorObject,
  isSet,
  ListObject,
  NONE,
  str,
  tuple,
  type Value,
} from "./values.js";

// CPython distinguishes a list cursor explicitly set to -1 from a released list.
export const ENDED = -2;
export class IndexedCursor extends Cells {
  constructor(
    readonly item: (index: number, node: Node) => Value | undefined,
    readonly limit?: number,
  ) {
    super([["position", int(0)]]);
  }
  /** A failed next() invalidates the cursor even if the original size is restored.
   * Pickle snapshots check the same invariant without consuming or invalidating it. */
  checkSize(run: Evaluator, source: Value | undefined, at: Node, advance: boolean): void {
    if (!source || (source.kind !== "dict" && !isSet(source))) return;
    if (source.cells.size === this.limit && !this.has("invalid")) return;
    if (advance) run.heap.set(this, "invalid", NONE);
    raiseInstance(
      run,
      "RuntimeError",
      (source.kind === "dict" ? "dictionary" : "Set") + " changed size during iteration",
      at,
    );
  }
  snapshot(index: number, at: Node): Value {
    const items: Value[] = [];
    if (index >= 0) {
      for (let value = this.item(index, at); value; value = this.item(++index, at)) items.push(value);
    }
    return new ListObject(items);
  }
}
export const isReverse = (type: string) => type === "reversed" || type === "list_reverseiterator";
const entries = new Set([
  "dict_reversekeyiterator",
  "dict_reversevalueiterator",
  "dict_reverseitemiterator",
  "dict_keyiterator",
  "dict_valueiterator",
  "dict_itemiterator",
  "set_iterator",
]);
const indexed = new Set([
  "iterator",
  "list_iterator",
  "tuple_iterator",
  "bytes_iterator",
  "bytearray_iterator",
  "str_iterator",
  "range_iterator",
  "longrange_iterator",
]);

export function iteratorLength(run: Evaluator, source: Value, at: Node): number {
  const size = lengthOf(run, source, at);
  if (size.kind !== "int") return refuse("iterator length is not known at compile time", at);
  if (size.value < 0) return raise("ValueError", "__len__() should return >= 0", at);
  return ssize(size.value, at);
}

function restore(run: Evaluator, it: IteratorObject, value: Value, at: Node): Value {
  const range = it.name === "range_iterator";
  const arg = range || isReverse(it.name) ? indexOf(run, value, at) : value;
  if (arg.kind === "dynamic") return refuse("iterator state must be known at compile time", at);
  if (arg.kind === "wide") return raise("OverflowError", "Python int too large to convert to C ssize_t", at);
  if (arg.kind !== "int" && arg.kind !== "bool") return raise("TypeError", "an integer is required", at);
  const index = ssize(Number(arg.value), at);
  const cursor = it.cursor!;
  const old = cursor.get("position");
  if (old?.kind !== "int") return refuse("this iterator is consumed at run time", at);
  const source = it.retained?.();
  if (!source || (old.value < 0 && source.kind !== "list")) return NONE;
  if (isReverse(it.name)) {
    run.heap.set(cursor, "position", int(Math.max(-1, Math.min(index, iteratorLength(run, source, at) - 1))));
    return NONE;
  }
  const min = source.kind === "list" || source.kind === "bytearray" ? -1 : 0;
  let next = Math.max(min, index);
  if (range) next += old.value;
  if (it.name !== "iterator") next = Math.min(next, iteratorLength(run, source, at));
  run.heap.set(cursor, "position", int(next));
  return NONE;
}

function cursorPosition(it: IteratorObject, at: Node) {
  const pos = it.cursor!.get("position");
  if (pos?.kind !== "int") return refuse("this iterator is consumed at run time", at);
  return pos;
}

/** Range and hash-table iterators materialize their remaining data before
 * builtin lookup. The live sequence iterators below use the opposite order. */
function snapshot(run: Evaluator, it: IteratorObject, at: Node): Value {
  const source = it.retained?.();
  const position = cursorPosition(it, at);
  if (source?.kind === "range") {
    const start = position.value < 0 ? lengthOf(run, source, at) : position;
    const rest = itemOf(run, source, { kind: "slice", start, stop: NONE, step: NONE }, at);
    return rangeReduction(run, rest, at);
  }
  if (!(it.cursor instanceof IndexedCursor)) return refuse("expected an indexed iterator", at);
  it.cursor.checkSize(run, source, at, false);
  const remaining = it.cursor.snapshot(position.value, at);
  return tuple([requireBuiltin(run, "iter", at), tuple([remaining])]);
}

function rangeReduction(run: Evaluator, rest: Value, at: Node): Value {
  return tuple([requireBuiltin(run, "iter", at), tuple([rest]), NONE]);
}

function reduce(run: Evaluator, it: IteratorObject, at: Node): Value {
  if (it.name === "enumerate") return enumerateReduction(run, it, at);
  if (it.name === "range_iterator" || entries.has(it.name)) return snapshot(run, it, at);
  // Resolving a non-string key may exhaust this very iterator. Snapshot
  // its source and position only after looking up the reconstruction callable.
  const iter =
    it.name === "reversed"
      ? run.builtins.get("reversed")!
      : requireBuiltin(run, it.name === "list_reverseiterator" ? "reversed" : "iter", at);
  const source = it.retained?.();
  if (it.name === "generic_alias_iterator") return tuple([iter, tuple([source ?? tuple([])])]);
  if (it.name === "callable_iterator") return tuple([iter, source ?? tuple([tuple([])])]);
  const position = cursorPosition(it, at);
  if (source && position.value >= 0) return tuple([iter, tuple([source]), position]);
  const empty =
    it.name === "list_iterator" || it.name === "list_reverseiterator"
      ? new ListObject([])
      : it.name === "str_iterator"
        ? str("")
        : tuple([]);
  return tuple([iter, tuple([empty])]);
}

function hint(run: Evaluator, it: IteratorObject, at: Node): Value {
  const pos = cursorPosition(it, at);
  const source = it.retained?.();
  if (!source || pos.value < 0) return int(0);
  if (source.kind === "instance" && !source.type.find("__len__")) return run.builtins.get("NotImplemented")!;
  const size = iteratorLength(run, source, at);
  if (isReverse(it.name)) return int(pos.value < size ? pos.value + 1 : 0);
  if (
    it.cursor instanceof IndexedCursor &&
    entries.has(it.name) &&
    (size !== it.cursor.limit || it.cursor.has("invalid"))
  )
    return int(0);
  return int(Math.max(0, size - pos.value));
}

function supports(type: string, name: string): boolean {
  const reduction = name === "__reduce__" || name === "__reduce_ex__";
  if (reduction)
    return (
      type === "generic_alias_iterator" ||
      type === "enumerate" ||
      isReverse(type) ||
      indexed.has(type) ||
      entries.has(type) ||
      type === "callable_iterator"
    );
  if (name === "__setstate__") return indexed.has(type) || isReverse(type);
  return name === "__length_hint__" && (indexed.has(type) || entries.has(type) || isReverse(type));
}

/** operator.length_hint uses the descriptor on the type. Both forms use the same cursor. */
export function iteratorAttribute(run: Evaluator, owner: IteratorObject | Builtin, name: string): Value | undefined {
  if (!supports(owner.name, name)) return;
  const bound = owner.kind === "iterator" ? owner : undefined;
  return {
    kind: "builtin",
    name,
    self: bound,
    call: ({ values, keywords }, at) => {
      const self = bound ?? values[0];
      if (self?.kind !== "iterator" || self.name !== owner.name || !self.cursor)
        return raise("TypeError", "invalid receiver for " + name, at);
      const count = name === "__reduce_ex__" || name === "__setstate__" ? 1 : 0;
      if (values.length !== count + (bound ? 0 : 1) || keywords.size)
        return raise("TypeError", name + "() takes exactly " + count + " arguments", at);
      if (self.cursor instanceof LongRangeCursor) {
        if (name === "__length_hint__") return integer(self.cursor.remaining(at));
        if (name === "__setstate__") return self.cursor.skip(run, values.at(-1)!, at);
        return rangeReduction(run, self.cursor.rest(at), at);
      }
      if (name === "__length_hint__") return hint(run, self, at);
      if (name === "__setstate__") return restore(run, self, values.at(-1)!, at);
      return reduce(run, self, at);
    },
  };
}
