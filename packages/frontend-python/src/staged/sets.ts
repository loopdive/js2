// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The common set algorithms for methods, binary operators and augmented assignment. */
import type { Node } from "../syntax.js";
import { allKeysIn, canonicalKeys, entryName, lookupName, memberName, missingKey, storeKey, enter } from "./dicts.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { elementsOf, iteratorOf, valuesOf } from "./iteration.js";
import { comparison } from "./operators.js";
import { copyOrder, differenceOrder, iterableOrder } from "./set-order.js";
import { takes, type Signature, type MethodOf } from "./signatures.js";
import { bool, DictObject, isSet, ListObject, NONE, tuple, type Value } from "./values.js";

/** Operators check the Python override first. Native set methods inspect the payload. */
export function setPayload(value: Value): Value {
  const data = value.kind === "instance" ? value.container : undefined;
  return data && isSet(data) ? data : value;
}

export function initSet(run: Evaluator, self: DictObject, sources: readonly Value[], at: Node): Value {
  for (const name of [...self.cells.keys()]) run.heap.delete(self.cells, name);
  for (const source of sources) apply(run, self, "|", source, at, true);
  return NONE;
}

type Operation = "|" | "-" | "&" | "^";
type Method = Signature<MethodOf<DictObject>>;

export const isSetOperation = (sign: string): sign is Operation =>
  sign === "|" || sign === "-" || sign === "&" || sign === "^";

/** Set and dict entries already have a hash. Only general iterables advance Python code. */
function visitKeys(run: Evaluator, source: Value, at: Node, visit: (key: Value, known?: string) => boolean): void {
  if (isSet(source) || source.kind === "dict") {
    for (const name of source.cells.keys()) if (visit(source.keyOf(name), name)) return;
  } else {
    for (const key of valuesOf(iteratorOf(run, source, at), at)) if (visit(key)) return;
  }
}

/** Canonical names do not depend on collision slots in either table. */
function directKeys(set: DictObject, source: Value): boolean {
  return isSet(source) && canonicalKeys(set) && canonicalKeys(source);
}

/** For an absent key in a fresh, untracked result. */
function put(result: DictObject, name: string, key: Value): void {
  result.keys.set(name, key);
  result.cells.set(name, NONE);
}

function remove(run: Evaluator, set: DictObject, name: string, tracked: boolean): void {
  if (!tracked) {
    set.cells.delete(name);
    return;
  }
  const value = set.keyOf(name);
  if (value.kind === "int" && value.value >= 0 && value.value < 8) set.deletedKey ??= "small";
  else set.deletedKey = "other";
  run.heap.delete(set.cells, name);
}

/** Update and difference_update commit one key at a time. Symmetric
 * difference needs unique keys and consumes a general iterable first. */
function apply(
  run: Evaluator,
  target: DictObject,
  op: "|" | "-" | "^",
  source: Value,
  at: Node,
  tracked: boolean,
): void {
  source = setPayload(source);
  if (target === source) {
    if (op !== "|") for (const name of [...target.cells.keys()]) remove(run, target, name, tracked);
    return;
  }
  if (op === "^" && !isSet(source) && source.kind !== "dict") source = setFrom(run, "set", [source], at);
  const fresh = target.cells.size === 0 && op === "|";
  const direct = !tracked && directKeys(target, source);
  visitKeys(run, source, at, (key, known) => {
    const name = direct ? known! : entryName(target, key, at, run, known);
    if (target.cells.has(name)) {
      if (op !== "|") remove(run, target, name, tracked);
    } else if (op !== "-") {
      if (direct) put(target, name, key);
      else storeKey(target, name, key, NONE, tracked ? run : undefined);
    }
    return false;
  });
  if (fresh) {
    if (isSet(source)) copyOrder(source, target);
    else if (source.kind !== "dict") iterableOrder(run, target, at);
  }
}

export function setFrom(run: Evaluator, kind: "set" | "frozenset", sources: readonly Value[], at: Node): DictObject {
  const result = new DictObject(kind);
  for (const source of sources) apply(run, result, "|", source, at, false);
  return result;
}

/** CPython uses the smaller set's representatives, preferring the right on ties.
 * For other iterables it stops as soon as all of the left side has matched. */
function intersection(run: Evaluator, left: DictObject, other: Value, at: Node): DictObject {
  other = setPayload(other);
  const result = new DictObject(left.kind);
  if (isSet(other) && other.cells.size > left.cells.size) [left, other] = [other, left];
  const direct = directKeys(left, other);
  visitKeys(run, other, at, (key, known) => {
    const probe = direct ? known! : lookupName(run, left, key, at, known);
    if (!left.cells.has(probe)) return false;
    if (direct) put(result, probe, key);
    else storeKey(result, lookupName(run, result, key, at, known ?? probe), key, NONE);
    return result.cells.size === left.cells.size;
  });
  return result;
}

export function setOperation(
  run: Evaluator,
  left: DictObject,
  op: Operation,
  sources: readonly Value[],
  at: Node,
  mutate = false,
): DictObject {
  const kind = left.kind === "frozenset" ? "frozenset" : "set";
  if (op === "&" && sources.length) {
    let result = left;
    for (const source of sources) result = intersection(run, result, source, at);
    if (!mutate) return result;
    for (const name of [...left.cells.keys()]) run.heap.delete(left.cells, name);
    apply(run, left, "|", result, at, true);
    return left;
  }
  const result = mutate ? left : setFrom(run, kind, [left], at);
  if (op !== "&") for (const source of sources) apply(run, result, op, source, at, mutate);
  if (!mutate && op === "-" && sources.length === 1 && isSet(sources[0]!)) differenceOrder(left, sources[0]!, result);
  return result;
}

function operation(op: Operation, mutate = false): Method {
  return takes(op === "^" ? 1 : [0, Infinity], (run, self, sources, at) => {
    const result = setOperation(run, self, op, sources, at, mutate);
    return mutate ? NONE : result;
  });
}

function predicate(expected: boolean): Method {
  return takes(1, (run, self, [source], at) => {
    if (isSet(source!)) return bool(allKeysIn(run, source!, self, at, expected));
    for (const item of valuesOf(iteratorOf(run, source!, at), at))
      if (self.cells.has(lookupName(run, self, item, at)) !== expected) return bool(false);
    return bool(true);
  });
}

function drop(run: Evaluator, self: DictObject, key: Value, at: Node, required: boolean): Value {
  const name = memberName(run, self, key, at);
  if (self.cells.has(name)) remove(run, self, name, true);
  else if (required) missingKey(run, key, at);
  return NONE;
}

const reduce: MethodOf<DictObject> = (run, self, _, at) =>
  tuple([run.builtins.get(self.kind)!, tuple([new ListObject(elementsOf(self, at))]), NONE]);

export const SET_OPERATIONS: Readonly<Record<string, Method>> = {
  __reduce__: takes(0, reduce),
  __reduce_ex__: takes(1, reduce),
  issuperset: predicate(true),
  isdisjoint: predicate(false),
  issubset: takes(1, (run, self, [source], at) => {
    const other = isSet(source!) ? source! : setFrom(run, "set", [source!], at);
    return bool(allKeysIn(run, self, other, at));
  }),
  __contains__: takes(1, (run, self, [key], at) => comparison(run, "in", key!, self, at)),
  union: operation("|"),
  difference: operation("-"),
  intersection: operation("&"),
  symmetric_difference: operation("^"),
};

export const SET_MUTATIONS: Readonly<Record<string, Method>> = {
  copy: takes(0, (run, self, _, at) => setFrom(run, "set", [self], at)),
  __init__: takes([0, 1], initSet),
  update: operation("|", true),
  difference_update: operation("-", true),
  intersection_update: operation("&", true),
  symmetric_difference_update: operation("^", true),
  add: takes(1, (run, self, [value], at) => {
    enter(self, value!, NONE, at, run, true);
    return NONE;
  }),
  pop: takes(0, (run, self, _, at) => {
    const first = elementsOf(self, at)[0];
    if (!first) return raise("KeyError", "pop from an empty set", at);
    drop(run, self, first, at, true);
    return first;
  }),
  discard: takes(1, (run, self, [value], at) => drop(run, self, value!, at, false)),
  remove: takes(1, (run, self, [value], at) => drop(run, self, value!, at, true)),
};
