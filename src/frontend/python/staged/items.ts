// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `object[index]`, and what an assignment can name. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { enter, keyName, missingKey } from "./dicts.js";
import { compared, keyOf } from "./scalars.js";
import { textOf } from "./text.js";
import {
  type DictObject,
  type Dynamic,
  int,
  isType,
  ListObject,
  type Scalar,
  type ScalarType,
  type Slice,
  str,
  tuple,
  typeName,
  type Value,
} from "./values.js";

export function itemOf(run: Evaluator, object: Value, given: Value, at: Node): Value {
  const index = object.kind === "instance" || object.kind === "dict" ? given : indexIn(run, given, at);
  switch (object.kind) {
    case "range":
      return itemOf(run, tuple(run.iterate(object, at)), index, at);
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

export function setItem(run: Evaluator, object: Value, given: Value, value: Value, at: Node): void {
  const index = object.kind === "list" ? indexIn(run, given, at) : given;
  if (object.kind === "list") {
    if (index.kind === "slice" || index.kind === "dynamic") refuse("this assignment to a list is not supported", at);
    const items = [...object.items];
    items[position(index, items.length, "list assignment", at)] = value;
    run.heap.set(object.cells, "items", tuple(items));
  } else if (object.kind === "dict") {
    enter(object, index, value, at, run.heap);
  } else if (!run.special(object, "__setitem__", [index, value], at))
    refuse(`an assignment to '${typeName(object)}[${typeName(index)}]' is not supported`, at);
}

/** What stands for an integer as an index or a bound. */
export const indexOf = (run: Evaluator, value: Value, at: Node): Value =>
  run.special(value, "__index__", [], at) ?? value;

const indexIn = (run: Evaluator, index: Value, at: Node): Value =>
  index.kind === "slice"
    ? {
        ...index,
        start: indexOf(run, index.start, at),
        stop: indexOf(run, index.stop, at),
        step: indexOf(run, index.step, at),
      }
    : indexOf(run, index, at);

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

function sliced<T>(items: readonly T[], { start, stop, step }: Slice, at: Node): readonly T[] {
  const bound = (value: Value, otherwise: number): number =>
    value.kind === "none"
      ? otherwise
      : value.kind === "int"
        ? value.value
        : refuse("a slice with bounds known only at run time is not supported here", at);
  const by = bound(step, 1);
  if (!by) return raise("ValueError", "slice step cannot be zero", at);
  const { length } = items;
  const [least, most] = by > 0 ? [0, length] : [-1, length - 1];
  const placeOf = (value: Value, otherwise: number): number => {
    const place = bound(value, otherwise);
    return value.kind === "none" ? place : Math.min(most, Math.max(least, place < 0 ? place + length : place));
  };
  const [first, end] = by > 0 ? [placeOf(start, 0), placeOf(stop, length)] : [placeOf(start, most), placeOf(stop, -1)];
  return Array.from({ length: Math.max(0, Math.ceil((end - first) / by)) }, (_, index) => items[first + index * by]!);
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
  const item = residual.make({ kind: "index", object: table, index: residual.of(index) });
  if (residual.counting.get(index.name)! <= items.length) residual.found.add(item);
  return residual.hold(type, item);
}
