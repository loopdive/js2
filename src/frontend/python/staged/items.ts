// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `object[index]`, and what an assignment can name. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { enter, keyName, missingKey } from "./dicts.js";
import { knownLength } from "./iteration.js";
import { compared, keyOf } from "./scalars.js";
import { textOf } from "./text.js";
import {
  type DictObject,
  type Dynamic,
  int,
  isType,
  ListObject,
  type Range,
  type Scalar,
  type ScalarType,
  type Slice,
  str,
  tuple,
  typeName,
  type Value,
} from "./values.js";

export function itemOf(run: Evaluator, object: Value, index: Value, at: Node): Value {
  switch (object.kind) {
    case "range":
      return itemOfRange(object, index, at);
    case "tuple":
    case "list":
      if (index.kind === "slice") {
        const items = sliced(object.items, index, at);
        return object.kind === "tuple" ? { ...object, items } : new ListObject(items);
      }
      return index.kind === "dynamic"
        ? fromTable(run, object.items, index, at)
        : object.items[position(index, object.items.length, typeName(object), at)]!;
    case "str": {
      const letters = [...object.value];
      if (index.kind === "slice") return str(sliced(letters, index, at).join(""));
      return index.kind === "dynamic"
        ? itemLater(run, object, "str", index)
        : str(letters[position(index, letters.length, "string", at)]!);
    }
    case "dict":
      if (index.kind === "dynamic") return fromTable(run, consecutive(object, at), index, at, true);
      return object.cells.get(keyName(index, at)) ?? missingKey(run, index, at);
    case "annotation":
      return object;
    case "builtin":
      if (isType(object)) return { kind: "annotation", name: object.name };
      break;
    case "class":
      return { kind: "annotation", name: object.name };
    case "dynamic":
      if (object.type.startsWith("list") && typeName(index) === "int")
        return itemLater(run, object, object.type.slice(5, -1) as ScalarType, index as Scalar);
      break;
    case "instance": {
      const own = run.special(object, "__getitem__", [index], at);
      if (own) return own;
    }
  }
  return refuse(`'${typeName(object)}[${typeName(index)}]' is not supported`, at);
}

export function setItem(run: Evaluator, object: Value, index: Value, value: Value, at: Node): void {
  if (object.kind === "list") {
    if (index.kind === "slice" || index.kind === "dynamic") refuse("this assignment to a list is not supported", at);
    const place = position(index, object.items.length, "list assignment", at);
    run.heap.change(object, (items) => (items[place] = value));
  } else if (object.kind === "dict") {
    enter(object, index, value, at, run.heap);
  } else if (!run.special(object, "__setitem__", [index, value], at))
    refuse(`an assignment to '${typeName(object)}[${typeName(index)}]' is not supported`, at);
}

/** The index in a list or text with `length` parts that `index` means. */
export function position(index: Value, length: number, what: string, at: Node): number {
  if (index.kind !== "int" && index.kind !== "bool") {
    const [kinds, given] =
      what === "string" ? ["integers", `'${typeName(index)}'`] : ["integers or slices", typeName(index)];
    return raise("TypeError", `${what.split(" ")[0]} indices must be ${kinds}, not ${given}`, at);
  }
  const wanted = Number(index.value);
  const place = wanted < 0 ? wanted + length : wanted;
  return place >= 0 && place < length ? place : raise("IndexError", `${what} index out of range`, at);
}

/** Where a slice of `length` items starts, where it stops and its steps, as `slice.indices` gives them. */
function placesOf({ start, stop, step }: Slice, length: number, at: Node): readonly [number, number, number] {
  const bound = (value: Value, otherwise: number): number =>
    value.kind === "none"
      ? otherwise
      : value.kind === "int" || value.kind === "bool"
        ? Number(value.value)
        : value.kind === "dynamic"
          ? refuse("a slice with bounds known only at run time is not supported here", at)
          : raise("TypeError", "slice indices must be integers or None or have an __index__ method", at);
  const by = bound(step, 1);
  if (by === 0) return raise("ValueError", "slice step cannot be zero", at);
  // Backwards the places go from the last to the one before the first.
  const [least, most] = by > 0 ? [0, length] : [-1, length - 1];
  const place = (value: Value, otherwise: number): number => {
    if (value.kind === "none") return otherwise;
    const wanted = bound(value, 0);
    return Math.min(most, Math.max(least, wanted < 0 ? wanted + length : wanted));
  };
  return by > 0 ? [place(start, least), place(stop, most), by] : [place(start, most), place(stop, least), by];
}

function sliced<T>(items: readonly T[], slice: Slice, at: Node): readonly T[] {
  const [start, stop, by] = placesOf(slice, items.length, at);
  if (by === 1) return items.slice(start, Math.max(start, stop));
  const taken: T[] = [];
  for (let index = start; by > 0 ? index < stop : index > stop; index += by) taken.push(items[index]!);
  return taken;
}

function itemOfRange(range: Range, index: Value, at: Node): Value {
  const length = knownLength(range);
  if (length === undefined || range.start.kind !== "int" || range.step.kind !== "int" || index.kind === "dynamic")
    return refuse("an item of a range known only at run time is not supported", at);
  const [first, by] = [range.start.value, range.step.value];
  if (index.kind !== "slice") return int(first + position(index, length, "range object", at) * by);
  const [start, stop, step] = placesOf(index, length, at);
  return { kind: "range", start: int(first + start * by), stop: int(first + stop * by), step: int(by * step) };
}

/** The values of a dict whose keys are 0, 1, 2 and so on. */
function consecutive(dict: DictObject, at: Node): readonly Value[] {
  return [...dict.cells.keys()].map(
    (_, index) =>
      dict.cells.get(keyName(int(index), at)) ??
      refuse("a key known only at run time needs a dict with the keys 0, 1, 2 and so on", at),
  );
}

const itemLater = ({ residual }: Evaluator, object: Scalar | Dynamic, type: ScalarType, index: Scalar): Value =>
  residual.hold(type, residual.make({ kind: "index", object: residual.of(object), index: residual.of(index) }));

/** One of the constants `items`, picked by the residual program. */
function fromTable(run: Evaluator, items: readonly Value[], index: Dynamic, at: Node, isDict = false): Value {
  const type = items[0] && typeName(items[0]);
  if (
    index.type !== "int" ||
    (type !== "int" && type !== "float" && type !== "str") ||
    items.some((item) => item.kind !== type)
  )
    return refuse("an index known only at run time needs constants of one type: numbers or texts", at);
  const { residual } = run;
  if (isDict) {
    const missing = () => textOf(run, index, at);
    run.assert(compared(residual, ">=", index, int(0))!, "KeyError", missing, at);
    run.assert(compared(residual, "<", index, int(items.length))!, "KeyError", missing, at);
  }
  const constants = items as readonly Scalar[];
  const table = residual.table(constants.map(keyOf).join(), () => constants.map((item) => residual.of(item)));
  return residual.hold(type, residual.make({ kind: "index", object: table, index: residual.of(index) }));
}
