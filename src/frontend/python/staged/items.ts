// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `object[index]`, and what an assignment can name. */
import { refuse } from "../diagnostics.js";
import type { Expression, Node } from "../syntax.js";
import { chosen } from "./branches.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { enter, keyName, missingKey } from "./dicts.js";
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

export function itemOf(run: Evaluator, object: Value, index: Value, at: Node): Value {
  switch (object.kind) {
    case "range":
      return itemOf(run, tuple(run.iterate(object, at)), index, at);
    case "tuple":
    case "list":
      return itemOfSequence(run, object, index, at);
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
  if (object.kind === "tuple") requirePlace(run, object.items.length, index as Dynamic, at);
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
  if (first.kind !== "tuple") return itemLater(run, readExpression(run, object, at), elementOf(object)!, index);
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

export function setItem(run: Evaluator, object: Value, index: Value, value: Value, at: Node): void {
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
    const items = [...object.known];
    items[position(index, items.length, "list assignment", at)] = value;
    run.heap.set(object.cells, "items", tuple(items));
  } else if (object.kind === "dict") {
    if (index.kind === "dynamic") setInDict(run, object, index, value, at);
    else enter(object, index, value, at, run.heap);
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

function sliced<T>(items: readonly T[], { start, stop, step }: Slice, at: Node): readonly T[] {
  const bound = (value: Value, otherwise: number): number =>
    value.kind === "none"
      ? otherwise
      : value.kind === "int"
        ? value.value
        : refuse("a slice with bounds known only at run time is not supported here", at);
  const by = bound(step, 1);
  if (by === 1) return items.slice(bound(start, 0), bound(stop, items.length));
  if (by === -1 && start.kind === "none" && stop.kind === "none") return [...items].reverse();
  return refuse("a slice with this step is not supported", at);
}

const itemLater = ({ residual }: Evaluator, object: Expression, type: ScalarType, index: Scalar): Value =>
  residual.hold(type, residual.make({ kind: "index", object, index: residual.of(index) }));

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
