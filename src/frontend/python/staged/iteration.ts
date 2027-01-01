// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a `for` loop, an unpacking or a function such as `zip` takes its values from. */
import { knownOrder } from "./set-order.js";
import { knownLength, longIterator } from "./ranges.js";
export { knownLength } from "./ranges.js";
import { unpackedParameter } from "./type-parameters.js";
import { machineOf } from "./suspension.js";
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { isBuffer, type ByteBuffer } from "./buffers.js";
import { raise, Raised } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { itemOf } from "./items.js";
import { isSequence, itemsOf, knownItems, type Sequence } from "./lists.js";
import { descriptorOf } from "./descriptors.js";
import { indexOf, MAX_SSIZE, ssize } from "./indices.js";
import { ENDED, IndexedCursor, iteratorLength, isReverse } from "./iterator-state.js";
import { comparison, isItem, isKnownTrue, lengthOf } from "./operators.js";
import {
  Cells,
  type DictObject,
  type Instance,
  int,
  IteratorObject,
  isNumber,
  isSet,
  NONE,
  type Places,
  type Scalar,
  str,
  tuple,
  typeName,
  type Value,
  type View,
} from "./values.js";

/** The same bound applies whether a loop or list() consumes a user-defined iterator. */
export const MAX_PASSES = 1_000_000;

/** PyObject_LengthHint can run user code. Probe after __iter__ and before
 * consuming the first item, even when no storage needs preallocation. */
export function collectionIterator(run: Evaluator, source: Value, at: Node): IteratorObject {
  const iterator = iteratorOf(run, source, at);
  if (source.kind === "instance" || source.kind === "class") {
    for (const name of ["__len__", "__length_hint__"]) {
      let result: Value | undefined;
      try {
        result = run.special(source, name, [], at);
        if (!result) continue;
        if (name === "__len__") result = indexOf(run, result, at);
      } catch (error) {
        if (matchesError(run, error, "TypeError")) continue;
        throw error;
      }
      if (name === "__length_hint__" && result === run.builtins.get("NotImplemented")) break;
      if (result.kind === "dynamic") return refuse("a collection length hint must be known", at);
      if (result.kind !== "int" && result.kind !== "bool" && result.kind !== "wide") {
        if (name === "__len__") continue;
        return raise("TypeError", "__length_hint__ must be an integer, not " + typeName(result), at);
      }
      if (ssize(Number(result.value), at) < 0) return raise("ValueError", name + "() should return >= 0", at);
      break;
    }
  }
  return iterator;
}

export const collect = (run: Evaluator, value: Value, at: Node): readonly Value[] =>
  value.kind === "instance" || value.kind === "class"
    ? [...valuesOf(collectionIterator(run, value, at), at)]
    : run.iterate(value, at);

/** Both next(it) and a saved it.__next__ advance the very same iterator. */
export function nextItem(run: Evaluator, iterator: IteratorObject, at: Node, otherwise?: Value): Value {
  const machine = machineOf(iterator);
  if (machine) return machine.send(at, NONE, undefined, otherwise);
  return iterator.next(at) ?? otherwise ?? run.raiseText("StopIteration", str(""), at, { args: [] });
}

/** Iteration failed in Python itself. Keep the arguments when crossing a library frame. */
function invalidIterator(value: Value, at: Node, returned?: Value): never {
  const message = returned
    ? `iter() returned non-iterator of type '${typeName(returned)}'`
    : `'${typeName(value)}' object is not iterable`;
  throw new Raised("TypeError", message, at, undefined, [str(message)]);
}

/** Keep Python's object identity for iter(), adapting it only where a loop consumes it. */
export function iterValue(run: Evaluator, value: Value, at: Node): IteratorObject | Instance {
  if (value.kind !== "instance" && value.kind !== "class") return iteratorOf(run, value, at);
  const type = value.kind === "class" ? value.metaclass : value.type;
  const own = run.special(value, "__iter__", [], at);
  if (!own && value.kind === "instance" && value.sequenceValue) return iteratorOf(run, value.sequenceValue, at);
  if (!own && type?.find("__getitem__")) {
    let steps = 0;
    return counting(
      run,
      "iterator",
      (index, node) => {
        if (index >= MAX_SSIZE) return raise("OverflowError", "iter index too large", node);
        if (!run.live && steps++ >= MAX_PASSES) refuse("an iterator at compile time has too many steps", node);
        return sequenceItem(run, value, index, node);
      },
      undefined,
      value,
    );
  }
  if (own?.kind === "iterator" || (own?.kind === "instance" && own.type.find("__next__"))) return own;
  return invalidIterator(value, at, own);
}

function matchesError(run: Evaluator, error: unknown, name: string): boolean {
  if (!(error instanceof Raised)) return false;
  const type = run.builtins.get(name);
  return error.value ? type?.kind === "class" && error.value.type.order.includes(type) : error.exception === name;
}

function advance(run: Evaluator, object: Instance, at: Node, stop: boolean): Value | undefined {
  run.live?.proceed(at);
  try {
    return run.special(object, "__next__", [], at);
  } catch (error) {
    if (stop && matchesError(run, error, "StopIteration")) return undefined;
    throw error;
  }
}

export function nextValue(run: Evaluator, object: Value, at: Node, otherwise?: Value): Value {
  if (object.kind === "iterator") return nextItem(run, object, at, otherwise);
  if (object.kind === "instance" && object.type.find("__next__"))
    return advance(run, object, at, otherwise !== undefined) ?? otherwise!;
  return raise("TypeError", `'${typeName(object)}' object is not an iterator`, at);
}

/** iter(callable, sentinel) compares the sentinel first. A recursive call can exhaust us. */
export function callableIterator(run: Evaluator, fn: Value, sentinel: Value, at: Node): IteratorObject {
  if (!isCallable(fn)) return raise("TypeError", "iter(v, w): v must be callable", at);
  let calls = 0;
  const state = new Cells([["arguments", tuple([fn, sentinel])]]);
  const retained = () => {
    const args = state.get("arguments");
    return args?.kind === "tuple" ? args : undefined;
  };
  const next = (node: Node): Value | undefined => {
    const args = retained();
    if (!args) return;
    if (!run.live && calls++ >= MAX_PASSES) refuse("an iterator at compile time has too many steps", node);
    run.live?.proceed(node);
    let value: Value | undefined;
    try {
      value = run.call(args.items[0]!, { values: [], keywords: new Map() }, node);
    } catch (error) {
      if (!matchesError(run, error, "StopIteration")) throw error;
    }
    if (!retained()) return;
    if (value && !isKnownTrue(run, isItem(run, args.items[1]!, value, node), node)) return value;
    run.heap.set(state, "arguments", NONE);
    return;
  };
  return new IteratorObject("callable_iterator", next, undefined, undefined, retained, state);
}

export function isCallable(value: Value): boolean {
  if (descriptorOf(value)?.role === "staticmethod") return true;
  if (value.kind === "instance") return value.type.find("__call__") !== undefined;
  return ["function", "method", "builtin", "class", "generic"].includes(value.kind);
}

/** An iterator whose state is how many values it has given. `at` answers the one with that number, if there is one. */
export function counting(
  run: Evaluator,
  name: string,
  at: (index: number, node: Node) => Value | undefined,
  places?: Omit<Places, "take"> & Partial<Pick<Places, "take">>,
  source?: Value,
  limit?: number,
): IteratorObject {
  const reverse = isReverse(name);
  const state = new IndexedCursor(at, limit);
  // Only Python's reverse sequence protocol releases its source on arbitrary exceptions.
  const read =
    reverse && source?.kind === "instance"
      ? (index: number, node: Node) => {
          try {
            return at(index, node);
          } catch (error) {
            run.heap.set(state, "position", int(ENDED));
            throw error;
          }
        }
      : at;
  if (reverse) state.set("position", int(limit! - 1));
  const take = (node: Node): void => {
    const position = state.get("position")!;
    if (position.kind !== "int" || position.value) refuse("this iterator has given values already", node);
    run.heap.set(state, "position", NONE);
    places!.take?.(node);
  };
  const next = (node: Node): Value | undefined => {
    run.live?.proceed(node);
    const position = state.get("position")!;
    if (position.kind !== "int") return refuse("the position of this iterator is known only at run time", node);
    // One that has ended stays so.
    if (position.value < 0) {
      if (reverse && position.value !== ENDED) run.heap.set(state, "position", int(ENDED));
      return;
    }
    if (limit !== undefined && source?.kind !== "list") state.checkSize(run, source, node, true);
    const value = read(position.value, node);
    run.heap.set(state, "position", int(value ? position.value + (reverse ? -1 : 1) : ENDED));
    return value;
  };
  const retained = source
    ? () => {
        if (source.kind === "range") return source;
        const pos = state.get("position");
        // GenericAlias transfers its single value on the first successful next().
        if (source.kind === "generic" && pos?.kind === "int" && pos.value !== 0) return undefined;
        return pos?.kind === "int" && pos.value === ENDED ? undefined : source;
      }
    : undefined;
  return new IteratorObject(name, next, places && { ...places, take }, undefined, retained, state);
}

/** The places of a list or a tuple, which a loop can change while it goes over them. */
const placesOf = (run: Evaluator, sequence: Sequence): Omit<Places, "take"> => ({
  isKnown: knownItems(sequence) !== undefined,
  isOver: (place, at) => comparison(run, ">=", place, lengthOf(run, sequence, at), at) as Scalar,
  item: (place, at) => itemOf(run, sequence, place, at),
});

/** The sequence protocol reads indices from the original end, never a reversed copy. */
export function reverseIterator(run: Evaluator, source: Value, at: Node): Value {
  const invalid = () => raise("TypeError", "'" + typeName(source) + "' object is not reversible", at);
  if (source.kind === "instance") {
    if (source.type.find("__reversed__")?.kind === "none") return invalid();
    const custom = run.special(source, "__reversed__", [], at);
    if (custom) return custom;
    if (!source.type.find("__getitem__") && !source.sequenceValue) return invalid();
  }
  if (source.kind === "dict") return overEntries(run, source, (key) => key, at, "dict_reversekeys");
  if (source.kind === "view" && source.of.kind === "dict")
    return overEntries(run, source.of, source.pick, at, source.name.replace("dict_", "dict_reverse"));
  if (isBuffer(source)) return bufferIterator(run, source, at, true);
  if (!isSequence(source) && source.kind !== "instance" && source.kind !== "str") return invalid();
  const letters = source.kind === "str" ? [...source.value] : undefined;
  const length = letters?.length ?? iteratorLength(run, source, at);
  return counting(
    run,
    source.kind === "list" ? "list_reverseiterator" : "reversed",
    (index, node) => {
      if (letters) return str(letters[index]!);
      if (isSequence(source)) return itemsOf(source, node)[index];
      return sequenceItem(run, source, index, node);
    },
    undefined,
    source,
    length,
  );
}

function sequenceItem(run: Evaluator, source: Value, index: number, at: Node): Value | undefined {
  try {
    return itemOf(run, source, int(index), at);
  } catch (error) {
    if (matchesError(run, error, "IndexError") || matchesError(run, error, "StopIteration")) return undefined;
    throw error;
  }
}

/** A reverse iterator starts at the old end, but reads live bytes on every step. */
function bufferIterator(run: Evaluator, value: ByteBuffer, at: Node, reverse = false): IteratorObject {
  if (value.kind === "memoryview") value.iterable(at);
  const size = (node: Node) => (value.kind === "memoryview" ? value.check(node).length : value.value.length);
  const length = size(at);
  const name = value.kind === "memoryview" ? "memory_iterator" : value.kind + "_iterator";
  return counting(
    run,
    reverse ? "reversed" : name,
    (index, node) => {
      if (index < 0 || index >= size(node)) return undefined;
      return value.kind === "memoryview" ? value.item(index, node) : int(value.value.charCodeAt(index));
    },
    undefined,
    value,
    reverse ? length : undefined,
  );
}

export function iteratorOf(run: Evaluator, value: Value, at: Node): IteratorObject {
  switch (value.kind) {
    case "annotation":
      if (value.alias || value.variable === "TypeVarTuple")
        return counting(
          run,
          "iterator",
          (index) => (index === 0 ? unpackedParameter(run, value, at) : undefined),
          undefined,
          value,
        );
      break;
    case "generic":
      return counting(
        run,
        "generic_alias_iterator",
        (index) => (index === 0 ? { ...value, unpacked: true } : undefined),
        undefined,
        value,
      );
    case "iterator":
      return value;
    case "tuple":
    case "list":
      return counting(
        run,
        `${value.kind}_iterator`,
        (index, node) => itemsOf(value, node)[index],
        placesOf(run, value),
        value,
      );
    case "memoryview":
    case "bytearray":
    case "bytes":
      return bufferIterator(run, value, at);
    case "str": {
      const letters = [...value.value];
      return counting(
        run,
        "str_iterator",
        (index) => (index < letters.length ? str(letters[index]!) : undefined),
        undefined,
        value,
      );
    }
    case "set":
    case "frozenset":
    case "dict":
      return overEntries(run, value, (key) => key, at);
    case "view":
      return overEntries(run, value.of, value.pick, at, value.name);
    case "range": {
      const wide = longIterator(run, value);
      if (wide) return wide;
      const { start, step } = value;
      const length = knownLength(value);
      if (length === undefined || start.kind !== "int" || step.kind !== "int") break;
      return counting(
        run,
        "range_iterator",
        (index) => (index < length ? int(start.value + index * step.value) : undefined),
        undefined,
        value,
      );
    }
    case "class":
    case "instance": {
      const own = iterValue(run, value, at);
      if (own.kind === "iterator") return own;
      let steps = 0;
      return new IteratorObject(typeName(own), (node) => {
        if (!run.live && steps++ >= MAX_PASSES) refuse("an iterator at compile time has too many steps", node);
        return advance(run, own, node, true);
      });
    }
  }
  return value.kind === "range" || (value.kind === "dynamic" && !isNumber(value))
    ? refuse("values whose number is known only at run time are not supported here", at)
    : invalidIterator(value, at);
}

const UNKNOWN_ORDER = "the order of this set is not supported: use sorted()";

/** Whether only the run knows how many values `value` has, for a loop of the residual program. */
export function hasLaterCount(value: Value): boolean {
  if (value.kind === "iterator") return value.places?.isKnown === false;
  return value.kind === "list" ? !value.known : value.kind === "range" && knownLength(value) === undefined;
}

/**
 * The elements of a set in Python's order, which follows from their hashes. A text has another one in each run, so any
 * order is right. A small integer is its own hash: below the size of the smallest table that Python can have for so many
 * elements, each has the place of its number, if no larger one has ever taken it.
 */
export function elementsOf(set: DictObject, at: Node): readonly Value[] {
  const elements = set.inOrder();
  if (elements.length < 2 || elements.every(({ kind }) => kind === "str" || kind === "bytes")) return elements;
  const order = knownOrder(set, elements);
  if (order) return order;
  if (set.deletedKey === "other") return refuse(UNKNOWN_ORDER, at);
  let size = 8;
  while (elements.length * 5 >= (size - 1) * 3) size *= 2;
  // False and True share hash slots with 0 and 1. Iteration must return
  // the original key, including its type and identity.
  const slot = (v: Value) => (v.kind === "int" || v.kind === "bool" ? Number(v.value) : -1);
  // Within the same aligned block the relative hash slots stay ordered
  // at every larger table size. Past deletions can displace an entry.
  const block = set.deletedKey ? 0 : Math.floor(slot(elements[0]!) / size);
  for (const element of elements) {
    const n = slot(element);
    if (n < 0 || n >= 0x7fff_ffff || Math.floor(n / size) !== block) return refuse(UNKNOWN_ORDER, at);
  }
  return [...elements].sort((a, b) => slot(a) - slot(b));
}

/** The values of `value` for a use that does not depend on their order. */
export const membersOf = (run: Evaluator, value: Value, at: Node): readonly Value[] =>
  isSet(value) ? value.inOrder() : run.iterate(value, at);

/** The same as a list or a tuple, also where only the run knows how many there are. */
export function gathered(run: Evaluator, value: Value, at: Node, ordered = false): Sequence {
  const all = value.kind === "iterator" && value.all ? value.all(at) : value;
  if (ordered && isSet(all)) return tuple(elementsOf(all, at));
  return isSequence(all) ? all : tuple(membersOf(run, all, at));
}

/** What a loop over the view gives. */
export const elementsOfView = ({ of, pick }: View): readonly Value[] =>
  of.entries().map(([key, value]) => pick(key, value));

function overEntries(run: Evaluator, object: DictObject, pick: View["pick"], at: Node, view = "dict_keys") {
  const { kind, cells } = object;
  const keys = kind === "dict" ? object.inOrder() : elementsOf(object, at);
  const names = [...cells.keys()];
  const reverse = view.startsWith("dict_reverse");
  const type = kind === "dict" ? view.slice(0, -1) + "iterator" : "set_iterator";
  return counting(
    run,
    type,
    (index, node) => {
      if (reverse) index = keys.length - 1 - index;
      const key = keys[index];
      if (!key) return undefined;
      if (kind !== "dict") return key;
      return pick(key, cells.get(names[index]!) ?? refuse("a loop over changing keys is not supported", node));
    },
    undefined,
    object,
    keys.length,
  );
}

/** What is left in it, one value when it is asked for. */
export function* valuesOf(iterator: IteratorObject, at: Node): Iterable<Value> {
  for (let value = iterator.next(at); value; value = iterator.next(at)) yield value;
}
