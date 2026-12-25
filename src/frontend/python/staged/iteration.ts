// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a `for` loop, an unpacking or a function such as `zip` takes its values from. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { Ended, raise, Raised } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { Cells, type DictObject, int, IteratorObject, str, typeName, type Value } from "./values.js";

/** An iterator whose state is how many values it has given. `at` answers the one with that number, if there is one. */
export function counting(
  run: Evaluator,
  name: string,
  at: (index: number, node: Node) => Value | undefined,
): IteratorObject {
  const state = new Cells([["position", int(0)]]);
  return new IteratorObject(name, (node) => {
    const position = state.get("position")!;
    if (position.kind !== "int") return refuse("the position of this iterator is known only at run time", node);
    const value = at(position.value, node);
    // One that has ended stays so.
    run.heap.set(state, "position", int(value ? position.value + 1 : Infinity));
    return value;
  });
}

export function iteratorOf(run: Evaluator, value: Value, at: Node): IteratorObject {
  switch (value.kind) {
    case "iterator":
      return value;
    case "tuple":
    case "list":
      return counting(run, `${value.kind}_iterator`, (index) => value.items[index]);
    case "str": {
      const letters = [...value.value];
      return counting(run, "str_iterator", (index) => (index < letters.length ? str(letters[index]!) : undefined));
    }
    case "dict":
    case "set":
      return overEntries(run, value, () => keysOf(value), at);
    case "view":
      return overEntries(run, value.of, () => value.read(), at);
    case "range": {
      const { start, stop, step } = value;
      if (start.kind !== "int" || stop.kind !== "int" || step.kind !== "int") break;
      const length = Math.max(0, Math.ceil((stop.value - start.value) / step.value));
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
    case "dynamic":
      if (value.type.startsWith("list")) break;
  }
  return value.kind === "range" || (value.kind === "dynamic" && value.type.startsWith("list"))
    ? refuse("values whose number is known only at run time are not supported here", at)
    : raise("TypeError", `'${typeName(value)}' object is not iterable`, at);
}

export const keysOf = ({ cells, keys }: DictObject): readonly Value[] => [...cells.keys()].map((key) => keys.get(key)!);

function overEntries(run: Evaluator, { kind, cells }: DictObject, read: () => readonly Value[], at: Node) {
  const { size } = cells;
  return counting(run, `${kind}_iterator`, (index) => {
    if (index === Infinity) return undefined;
    if (cells.size !== size)
      raise("RuntimeError", `${kind === "dict" ? "dictionary" : "Set"} changed size during iteration`, at);
    return read()[index];
  });
}

/** What is left in it, one value when it is asked for. */
export function* valuesOf(iterator: IteratorObject, at: Node): Iterable<Value> {
  for (let value = iterator.next(at); value; value = iterator.next(at)) yield value;
}

/**
 * The values of a generator expression, all of them now. Python makes each when it is asked for, which nobody can tell
 * unless one of them does something.
 */
export function generated(run: Evaluator, at: Node, make: () => readonly Value[]): IteratorObject {
  const { heap, residual } = run;
  const mark = heap.mark();
  const { effects } = residual;
  let values: readonly Value[];
  try {
    values = make();
  } catch (error) {
    if (!(error instanceof Raised || error instanceof Ended)) throw error;
    return refuse("a generator that may raise an exception is not supported", at);
  }
  if (residual.effects !== effects || heap.changesSince(mark).some(({ before }) => before))
    refuse("a generator that changes or prints something is not supported", at);
  return counting(run, "generator", (index) => values[index]);
}
