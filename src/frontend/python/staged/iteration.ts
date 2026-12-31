// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a `for` loop, an unpacking or a function such as `zip` takes its values from. */
import { unpackedParameter } from "./type-parameters.js";
import { machineOf } from "./suspension.js";
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import type { ByteBuffer } from "./buffers.js";
import { raiseInstance } from "./exceptions.js";
import { raise, Raised } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { itemOf } from "./items.js";
import { isSequence, itemsOf, knownItems, type Sequence } from "./lists.js";
import { comparison, lengthOf } from "./operators.js";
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
  type Range,
  type Scalar,
  str,
  tuple,
  typeName,
  type Value,
  type View,
} from "./values.js";

/** The same bound applies whether a loop or list() consumes a user-defined iterator. */
export const MAX_PASSES = 1_000_000;

/** Both next(it) and a saved it.__next__ advance the very same iterator. */
export function nextItem(run: Evaluator, iterator: IteratorObject, at: Node, otherwise?: Value): Value {
  const machine = machineOf(iterator);
  if (machine) return machine.send(at, NONE, undefined, otherwise);
  return iterator.next(at) ?? otherwise ?? run.raiseText("StopIteration", str(""), at, { args: [] });
}

/** Keep Python's object identity for iter(), adapting it only where a loop consumes it. */
export function iterValue(run: Evaluator, value: Value, at: Node): IteratorObject | Instance {
  if (value.kind !== "instance") return iteratorOf(run, value, at);
  const own = run.special(value, "__iter__", [], at);
  if (!own && value.sequenceValue) return iteratorOf(run, value.sequenceValue, at);
  if (!own && !value.type.find("__iter__") && value.type.find("__getitem__")) {
    return counting(
      run,
      "iterator",
      (index, node) => {
        if (!run.live && index >= MAX_PASSES) refuse("an iterator at compile time has too many steps", node);
        try {
          return itemOf(run, value, int(index), node);
        } catch (error) {
          if (matchesError(run, error, "IndexError") || matchesError(run, error, "StopIteration")) return undefined;
          throw error;
        }
      },
      undefined,
      value,
    );
  }
  if (!own) return raise("TypeError", `'${typeName(value)}' object is not iterable`, at);
  if (own.kind === "iterator" || (own.kind === "instance" && own.type.find("__next__"))) return own;
  return raise("TypeError", `iter() returned non-iterator of type '${typeName(own)}'`, at);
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

const ENDED = -1;

/** An iterator whose state is how many values it has given. `at` answers the one with that number, if there is one. */
export function counting(
  run: Evaluator,
  name: string,
  at: (index: number, node: Node) => Value | undefined,
  places?: Omit<Places, "take"> & Partial<Pick<Places, "take">>,
  source?: Value,
): IteratorObject {
  const state = new Cells([["position", int(0)]]);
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
    const value = position.value === ENDED ? undefined : at(position.value, node);
    run.heap.set(state, "position", int(value ? position.value + 1 : ENDED));
    return value;
  };
  const retained = source
    ? () => {
        const pos = state.get("position");
        return pos?.kind === "int" && pos.value === ENDED ? undefined : source;
      }
    : undefined;
  return new IteratorObject(name, next, places && { ...places, take }, undefined, retained);
}

/** The places of a list or a tuple, which a loop can change while it goes over them. */
const placesOf = (run: Evaluator, sequence: Sequence): Omit<Places, "take"> => ({
  isKnown: knownItems(sequence) !== undefined,
  isOver: (place, at) => comparison(run, ">=", place, lengthOf(run, sequence, at), at) as Scalar,
  item: (place, at) => itemOf(run, sequence, place, at),
});

/** A reverse iterator starts at the old end, but reads live bytes on every step. */
export function bufferIterator(run: Evaluator, value: ByteBuffer, at: Node, reverse = false): IteratorObject {
  if (value.kind === "memoryview") value.iterable(at);
  const size = (node: Node) => (value.kind === "memoryview" ? value.check(node).length : value.value.length);
  const length = size(at);
  const name = value.kind === "memoryview" ? "memory_iterator" : value.kind + "_iterator";
  return counting(
    run,
    reverse ? "reversed" : name,
    (offset, node) => {
      const index = reverse ? length - 1 - offset : offset;
      if (index < 0 || index >= size(node)) return undefined;
      return value.kind === "memoryview" ? value.item(index, node) : int(value.value.charCodeAt(index));
    },
    undefined,
    value,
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
      return overEntries(run, value.of, value.pick, at);
    case "range": {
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
    : raise("TypeError", `'${typeName(value)}' object is not iterable`, at);
}

/** How many numbers a range has, if that is known. */
export const knownLength = ({ start, stop, step }: Range): number | undefined =>
  start.kind === "int" && stop.kind === "int" && step.kind === "int"
    ? Math.max(0, Math.ceil((stop.value - start.value) / step.value))
    : undefined;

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
  if (elements.length < 2 || elements.every(({ kind }) => kind === "str")) return elements;
  if (set.deletedKey === "other") return refuse(UNKNOWN_ORDER, at);
  let size = 8;
  while (elements.length * 5 >= (size - 1) * 3) size *= 2;
  const numbers = elements.map((value) => (value.kind === "int" ? value.value : -1));
  // Within the same aligned block the relative hash slots stay ordered
  // at every larger table size. Past deletions can displace an entry.
  const block = set.deletedKey ? 0 : Math.floor(numbers[0]! / size);
  if (numbers.some((n) => n < 0 || n >= 0x7fff_ffff || Math.floor(n / size) !== block))
    return refuse(UNKNOWN_ORDER, at);
  return numbers.sort((left, right) => left - right).map(int);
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

function overEntries(run: Evaluator, object: DictObject, pick: View["pick"], at: Node) {
  const { kind, cells } = object;
  const keys = kind === "dict" ? object.inOrder() : elementsOf(object, at);
  const names = [...cells.keys()];
  return counting(run, kind === "dict" ? "dict_iterator" : "set_iterator", (index, node) => {
    if (cells.size !== keys.length)
      raiseInstance(
        run,
        "RuntimeError",
        `${kind === "dict" ? "dictionary" : "Set"} changed size during iteration`,
        node,
      );
    const key = keys[index];
    if (!key) return undefined;
    if (kind !== "dict") return key;
    return pick(key, cells.get(names[index]!) ?? refuse("a loop over changing keys is not supported", node));
  });
}

/** What is left in it, one value when it is asked for. */
export function* valuesOf(iterator: IteratorObject, at: Node): Iterable<Value> {
  for (let value = iterator.next(at); value; value = iterator.next(at)) yield value;
}
