// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `object[index]`, and what an assignment can name. */
import { refuse } from "../diagnostics.js";
import type { Expression, Node } from "../syntax.js";
import { chosen } from "./branches.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { enter, keyName, missingKey } from "./dicts.js";
import { knownLength } from "./iteration.js";
import {
  asItem,
  commonType,
  comparedLater,
  elementOf,
  knownItems,
  madeLater,
  placeLater,
  readExpression,
  type Sequence,
} from "./lists.js";
import { compared } from "./scalars.js";
import { reprOf } from "./text.js";
import {
  bool,
  bytes,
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

export function itemOf(run: Evaluator, object: Value, given: Value, at: Node): Value {
  const index = object.kind === "instance" || object.kind === "dict" ? given : indexIn(run, given, at);
  switch (object.kind) {
    case "range":
      return itemOfRange(object, index, at);
    case "tuple":
    case "list":
      return itemOfSequence(run, object, index, at);
    case "bytes":
      if (index.kind === "slice") return bytes(sliced([...object.value], index, at).join(""));
      if (index.kind === "dynamic") return refuse("a bytes index known only at run time is not supported", at);
      return int(object.value.charCodeAt(position(index, object.value.length, "byte", at)));
    case "str": {
      const letters = [...object.value];
      if (index.kind === "slice") return str(sliced(letters, index, at).join(""));
      return index.kind === "dynamic"
        ? itemLater(run, run.residual.of(object), "str", index)
        : str(letters[position(index, letters.length, "string", at)]!);
    }
    case "dict":
      if (index.kind === "dynamic") return fromDict(run, object, index, at);
      return object.cells.get(keyName(index, at)) ?? missingKey(run, index, at);
    case "annotation":
      return object;
    case "builtin":
      if (isType(object)) return { kind: "annotation", name: object.name };
      break;
    case "class":
      return { kind: "annotation", name: object.name };
    case "instance": {
      const own = run.special(object, "__getitem__", [index], at);
      if (own) return own;
    }
  }
  return refuse(`'${typeName(object)}[${typeName(index)}]' is not supported`, at);
}

function itemOfSequence(run: Evaluator, object: Sequence, index: Value, at: Node): Value {
  const items = knownItems(object);
  if (index.kind === "slice") {
    if (items && ![index.start, index.stop, index.step].some(({ kind }) => kind === "dynamic")) {
      const part = sliced(items, index, at);
      return object.kind === "tuple" ? { ...object, items: part } : new ListObject(part);
    }
    if (object.kind === "tuple") return refuse("a slice of a tuple with a bound known only at run time", at);
    return slicedLater(run, object, index, at);
  }
  if (items && index.kind !== "dynamic") return items[position(index, items.length, typeName(object), at)]!;
  if (typeName(index) !== "int" && typeName(index) !== "bool") position(index, 0, typeName(object), at);
  if (object.kind === "tuple" && !isPlaceIn(run, items!, index as Dynamic))
    requirePlace(run, object.items.length, index as Dynamic, at);
  return items
    ? pickedLater(run, object, index as Dynamic, at)
    : itemLater(run, readExpression(run, object, at), elementOf(object)!, index as Scalar);
}

/** The residual program has a list for a tuple, and would say so. */
function requirePlace(run: Evaluator, length: number, index: Dynamic, at: Node): void {
  for (const [operator, bound] of [
    [">=", -length],
    ["<", length],
  ] as const)
    run.assert(compared(run.residual, operator, index, int(bound))!, "IndexError", str("tuple index out of range"), at);
}

/** The item at a place that only the run knows. Of tuples, each of its items is one of a column. */
function pickedLater(run: Evaluator, object: Sequence, index: Dynamic, at: Node): Value {
  const items = knownItems(object)!;
  const [first] = items;
  if (!first) return raise("IndexError", `${typeName(object)} index out of range`, at);
  if (first.kind !== "tuple") {
    const item = itemAt(run, readExpression(run, object, at), index);
    if (isPlaceIn(run, items, index)) run.residual.found.add(item);
    return run.residual.hold(elementOf(object)!, item);
  }
  const rows = items.map((item) =>
    item.kind === "tuple" && item.items.length === first.items.length
      ? item.items
      : refuse("a place known only at run time needs tuples of one length", at),
  );
  return tuple(first.items.map((_, column) => pickedLater(run, tuple(rows.map((row) => row[column]!)), index, at)));
}

function slicedLater(run: Evaluator, list: ListObject, { start, stop, step }: Slice, at: Node): ListObject {
  const { residual } = run;
  const bound = (value: Value): Expression | undefined => {
    if (value.kind === "none") return undefined;
    return typeName(value) === "int" ? residual.of(value as Scalar) : refuse("this slice is not supported", at);
  };
  const index = residual.make({ kind: "slice", start: bound(start), stop: bound(stop), step: bound(step) });
  const object = readExpression(run, list, at);
  return new ListObject(residual.holdList(elementOf(list)!, residual.make({ kind: "index", object, index })));
}

export function setItem(run: Evaluator, object: Value, given: Value, value: Value, at: Node): void {
  const index = object.kind === "list" ? indexIn(run, given, at) : given;
  if (object.kind === "list") {
    if (index.kind === "slice") refuse("an assignment to a part of a list is not supported", at);
    if (index.kind === "dynamic" || !object.known) {
      const list = madeLater(run, object, at);
      const { residual } = run;
      const place =
        typeName(index) === "int" ? residual.of(index as Scalar) : position(index, 0, "list assignment", at);
      const target = residual.make({ kind: "index", object: residual.of(list), index: place as Expression });
      residual.emit({ kind: "assign", target, annotation: undefined, value: asItem(run, list, value, at) });
      return;
    }
    const place = position(index, object.known.length, "list assignment", at);
    run.heap.change(object, (items) => (items[place] = value));
  } else if (object.kind === "dict") {
    if (index.kind === "dynamic") setInDict(run, object, index, value, at);
    else enter(object, index, value, at, run.heap);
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
  return place >= 0 && place < length
    ? place
    : raise("IndexError", what === "byte" ? "index out of range" : `${what} index out of range`, at);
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

const itemAt = ({ residual }: Evaluator, object: Expression, index: Scalar): Expression =>
  residual.make({ kind: "index", object, index: residual.of(index) });

const itemLater = (run: Evaluator, object: Expression, type: ScalarType, index: Scalar): Value =>
  run.residual.hold(type, itemAt(run, object, index));

/** Whether `index` counts the passes of a loop that ends before the last of `items`. */
const isPlaceIn = ({ residual }: Evaluator, items: readonly Value[], { name }: Dynamic): boolean =>
  residual.counting.get(name)! <= items.length;

/** Whether the keys of a dict are 0, 1, 2 and so on, which are the places of its values. */
const isConsecutive = (keys: readonly Value[]): boolean =>
  keys.every((key, index) => key.kind === "int" && key.value === index);

/** Whether `dict` has a key that only the run knows. */
export function hasKey(run: Evaluator, dict: DictObject, key: Dynamic, at: Node): Scalar {
  const keys = dict.inOrder();
  if (!keys.length) return bool(false);
  if (typeName(key) !== "float" && commonType(keys) === typeName(key))
    return comparedLater(run, "in", key, tuple(keys), at);
  return refuse(`a key of type ${typeName(key)} known only at run time needs a dict with keys of this type`, at);
}

function requireKey(run: Evaluator, dict: DictObject, key: Dynamic, at: Node): void {
  run.assert(hasKey(run, dict, key, at), "KeyError", () => reprOf(run, key, at), at);
}

function fromDict(run: Evaluator, dict: DictObject, key: Dynamic, at: Node): Value {
  requireKey(run, dict, key, at);
  const keys = dict.inOrder();
  const place = isConsecutive(keys) ? key : placeLater(run, tuple(keys), key, at);
  return pickedLater(run, tuple([...dict.cells.values()]), place, at);
}

/** `dict[key] = value` for one of its keys: the code asks for each whether it is the one. */
function setInDict(run: Evaluator, dict: DictObject, key: Dynamic, value: Value, at: Node): void {
  const isThere = hasKey(run, dict, key, at);
  const detail = "a new key of a dict known only at run time is not supported";
  if (isThere.kind === "bool") refuse(detail, at);
  run.assert(isThere, "NotImplementedError", str(detail), at);
  for (const each of dict.inOrder()) {
    const name = keyName(each, at);
    const isIt = compared(run.residual, "==", key, each)!;
    const next = chosen(
      run,
      isIt,
      () => value,
      () => dict.cells.get(name)!,
      at,
    );
    run.heap.set(dict.cells, name, next);
  }
}
