// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a `for` loop, an unpacking or a function such as `zip` takes its values from. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { keysOf } from "./dicts.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { itemOf } from "./items.js";
import { isSequence, itemsOf, knownItems, type Sequence } from "./lists.js";
import { comparison, lengthOf } from "./operators.js";
import {
  Cells,
  type DictObject,
  int,
  IteratorObject,
  isNumber,
  NONE,
  type Places,
  type Range,
  type Scalar,
  str,
  tuple,
  typeName,
  type Value,
} from "./values.js";

const ENDED = -1;

/** An iterator whose state is how many values it has given. `at` answers the one with that number, if there is one. */
export function counting(
  run: Evaluator,
  name: string,
  at: (index: number, node: Node) => Value | undefined,
  places?: Omit<Places, "take"> & Partial<Pick<Places, "take">>,
): IteratorObject {
  const state = new Cells([["position", int(0)]]);
  const take = (node: Node): void => {
    const position = state.get("position")!;
    if (position.kind !== "int" || position.value) refuse("this iterator has given values already", node);
    run.heap.set(state, "position", NONE);
    places!.take?.(node);
  };
  const next = (node: Node): Value | undefined => {
    const position = state.get("position")!;
    if (position.kind !== "int") return refuse("the position of this iterator is known only at run time", node);
    // One that has ended stays so.
    const value = position.value === ENDED ? undefined : at(position.value, node);
    run.heap.set(state, "position", int(value ? position.value + 1 : ENDED));
    return value;
  };
  return new IteratorObject(name, next, places && { ...places, take });
}

/** The places of a list or a tuple, which a loop can change while it goes over them. */
const placesOf = (run: Evaluator, sequence: Sequence): Omit<Places, "take"> => ({
  isKnown: knownItems(sequence) !== undefined,
  isOver: (place, at) => comparison(run, ">=", place, lengthOf(run, sequence, at), at) as Scalar,
  item: (place, at) => itemOf(run, sequence, place, at),
});

export function iteratorOf(run: Evaluator, value: Value, at: Node): IteratorObject {
  switch (value.kind) {
    case "iterator":
      return value;
    case "tuple":
    case "list":
      return counting(
        run,
        `${value.kind}_iterator`,
        (index, node) => itemsOf(value, node)[index],
        placesOf(run, value),
      );
    case "str": {
      const letters = [...value.value];
      return counting(run, "str_iterator", (index) => (index < letters.length ? str(letters[index]!) : undefined));
    }
    case "set":
      requireOrder(value, at);
      return overEntries(run, value, () => keysOf(value), at);
    case "dict":
      return overEntries(run, value, () => keysOf(value), at);
    case "view":
      return overEntries(run, value.of, () => value.read(), at);
    case "range": {
      const { start, step } = value;
      const length = knownLength(value);
      if (length === undefined || start.kind !== "int" || step.kind !== "int") break;
      return counting(run, "range_iterator", (index) =>
        index < length ? int(start.value + index * step.value) : undefined,
      );
    }
    case "instance": {
      const own = run.special(value, "__iter__", [], at);
      if (own?.kind === "instance") return refuse("an instance as an iterator is not supported", at);
      if (own) return iteratorOf(run, own, at);
      if (value.type.find("__getitem__")) refuse("a loop over an instance needs __iter__", at);
      break;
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

/** Whether only the run knows how many values `value` has, for a loop of the residual program. */
export function hasLaterCount(value: Value): boolean {
  if (value.kind === "iterator") return value.places?.isKnown === false;
  return value.kind === "list" ? !value.known : value.kind === "range" && knownLength(value) === undefined;
}

/** Python's order of a set follows from its hashes, which for texts are others in each run. */
function requireOrder(set: DictObject, at: Node): void {
  if (set.cells.size > 1 && keysOf(set).some(({ kind }) => kind !== "str"))
    refuse("the order of this set is not supported: use sorted()", at);
}

/** The values of `value` for a use that does not depend on their order. */
export const membersOf = (run: Evaluator, value: Value, at: Node): readonly Value[] =>
  value.kind === "set" ? keysOf(value) : run.iterate(value, at);

/** The same as a list or a tuple, also where only the run knows how many there are. */
export function gathered(run: Evaluator, value: Value, at: Node): Sequence {
  const all = value.kind === "iterator" && value.all ? value.all(at) : value;
  return isSequence(all) ? all : tuple(membersOf(run, all, at));
}

function overEntries(run: Evaluator, { kind, cells }: DictObject, read: () => readonly Value[], at: Node) {
  const { size } = cells;
  return counting(run, `${kind}_iterator`, (index) => {
    if (cells.size !== size)
      raise("RuntimeError", `${kind === "dict" ? "dictionary" : "Set"} changed size during iteration`, at);
    return read()[index];
  });
}

/** What is left in it, one value when it is asked for. */
export function* valuesOf(iterator: IteratorObject, at: Node): Iterable<Value> {
  for (let value = iterator.next(at); value; value = iterator.next(at)) yield value;
}
