// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `object[index]`, and what an assignment can name. */
import { subscriptType } from "./generics.js";
import { indexIn, lettersOf, placesOf, position } from "./indices.js";
import { bufferItem, writeBuffer } from "./buffers.js";
import { refuse } from "../diagnostics.js";
import type { Expression, Node } from "../syntax.js";
import { chosen } from "./branches.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { enter, lookupName, missingKey } from "./dicts.js";
import { itemOfRange } from "./ranges.js";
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
  type Scalar,
  type ScalarType,
  type Slice,
  str,
  tuple,
  typeName,
  type Value,
} from "./values.js";

export function itemOf(run: Evaluator, object: Value, given: Value, at: Node): Value {
  if (object.kind === "generic" || isType(object)) return subscriptType(run, object, given, at);
  if (object.kind === "range") return itemOfRange(run, object, given, at);
  const index = object.kind === "instance" || object.kind === "dict" ? given : indexIn(run, given, at);
  switch (object.kind) {
    case "tuple":
    case "list":
      return itemOfSequence(run, object, index, at);
    case "bytes":
    case "bytearray":
    case "memoryview":
      return bufferItem(run, object, index, at);
    case "str": {
      const letters = lettersOf(object);
      if (index.kind === "slice") {
        const bounds = placesOf(index, letters.length, at);
        // Only a full forward slice can reuse the original text object.
        if (bounds[0] === 0 && bounds[1] === letters.length && bounds[2] === 1) return object;
        const part = sliced(letters, bounds);
        return str(typeof part === "string" ? part : part.join(""));
      }
      return index.kind === "dynamic"
        ? itemLater(run, run.residual.of(object), "str", index)
        : str(letters[position(index, letters.length, "string", at)]!);
    }
    case "dict":
      if (index.kind === "dynamic") return fromDict(run, object, index, at);
      return object.cells.get(lookupName(run, object, index, at)) ?? missingItem(run, object, index, at);
    case "instance": {
      const own = run.special(object, "__getitem__", [index], at);
      if (own) return own;
      if (object.sequenceValue) return itemOf(run, object.sequenceValue, index, at);
      if (!object.type.isFromLibrary && !object.type.order.some((base) => base.builtin && base.name !== "object"))
        return raise("TypeError", `'${typeName(object)}' object is not subscriptable`, at);
    }
  }
  return refuse(`'${typeName(object)}[${typeName(index)}]' is not supported`, at);
}

export function missingItem(run: Evaluator, dict: DictObject, key: Value, at: Node): Value {
  const factory = dict.factory?.get("default_factory");
  if (!factory || factory.kind === "none") return missingKey(run, key, at);
  const item = run.call(factory, { values: [], keywords: new Map() }, at);
  // Recursive factories can install a value while resolving the same key.
  const current = dict.cells.get(lookupName(run, dict, key, at));
  if (current) return current;
  enter(dict, key, item, at, run, true);
  return item;
}

function itemOfSequence(run: Evaluator, object: Sequence, index: Value, at: Node): Value {
  const items = knownItems(object);
  if (index.kind === "slice") {
    if (items && ![index.start, index.stop, index.step].some(({ kind }) => kind === "dynamic")) {
      const part = sliced(items, placesOf(index, items.length, at));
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
  if (object.kind === "memoryview" || object.kind === "bytearray") {
    writeBuffer(run, object, indexIn(run, given, at), value, at);
    return;
  }
  const index = object.kind === "list" ? indexIn(run, given, at) : given;
  if (object.kind === "list") {
    if (index.kind === "slice") {
      changeSlice(run, object, index, at, value);
      return;
    }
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
    else enter(object, index, value, at, run, true);
  } else if (!run.special(object, "__setitem__", [index, value], at)) {
    if (object.kind === "instance") {
      const types = run.modules.get("types");
      const proxy = types?.kind === "module" && object.type === types.cells.get("MappingProxyType");
      if (proxy || !object.type.isFromLibrary)
        raise(
          "TypeError",
          `'${proxy ? "mappingproxy" : object.type.name}' object does not support item assignment`,
          at,
        );
    }
    refuse(`an assignment to '${typeName(object)}[${typeName(index)}]' is not supported`, at);
  }
}

export function deleteItem(run: Evaluator, object: Value, index: Value, target: Node): void {
  if (object.kind === "memoryview") {
    raise(
      "TypeError",
      object.check(target).readOnly ? "cannot modify read-only memory" : "cannot delete memory",
      target,
    );
  }
  if (object.kind === "bytearray") {
    const key = indexIn(run, index, target);
    if (key.kind === "slice") {
      writeBuffer(run, object, key, bytes(""), target);
      return;
    }
    if (key.kind === "dynamic") refuse("deleting a byte needs a known index", target);
    const i = position(key, object.value.length, "bytearray", target);
    object.replace(run, object.value.slice(0, i) + object.value.slice(i + 1), target);
    return;
  }
  if (object.kind === "list") {
    const key = indexIn(run, index, target);
    if (key.kind === "slice") {
      changeSlice(run, object, key, target);
      return;
    }
    if (!object.known || key.kind === "dynamic")
      refuse("deleting an item of a list needs a known index and list", target);
    const place = position(key, object.known.length, "list assignment", target);
    run.heap.change(object, (items) => items.splice(place, 1));
    return;
  }
  if (object.kind !== "dict") {
    if (!run.special(object, "__delitem__", [index], target)) refuse("'del' of this is not supported", target);
    return;
  }
  const key = lookupName(run, object, index, target);
  if (!object.cells.has(key)) missingKey(run, index, target);
  run.heap.delete(object.cells, key);
}

/** Materialize the replacement before changing the list, including assignments from itself. */
function changeSlice(run: Evaluator, list: ListObject, index: Slice, at: Node, value?: Value): void {
  const prior = list.known ?? refuse("changing a list slice requires known items", at);
  const [start, stop, step] = placesOf(index, prior.length, at);
  const replacement = value ? run.iterate(value, at) : [];
  const items = list.known!;
  if (step === 1) {
    const end = Math.max(start, stop);
    run.heap.set(list.cells, "items", tuple([...items.slice(0, start), ...replacement, ...items.slice(end)]));
    return;
  }
  const count = Math.max(0, Math.ceil((stop - start) / step));
  if (value && replacement.length !== count)
    raise(
      "ValueError",
      `attempt to assign sequence of size ${replacement.length} to extended slice of size ${count}`,
      at,
    );
  if (!value) {
    const keep = items.filter((_, i) => {
      const k = (i - start) / step;
      return !Number.isInteger(k) || k < 0 || k >= count;
    });
    run.heap.set(list.cells, "items", tuple(keep));
  } else
    run.heap.change(list, (data) =>
      replacement.forEach((v, i) => {
        data[start + i * step] = v;
      }),
    );
}

export { indexOf, position } from "./indices.js";

type Bounds = ReturnType<typeof placesOf>;
function sliced(items: readonly Value[], bounds: Bounds): readonly Value[];
function sliced(items: string | readonly string[], bounds: Bounds): string | readonly string[];
function sliced(
  items: string | readonly (string | Value)[],
  [start, stop, by]: Bounds,
): string | readonly (string | Value)[] {
  if (by === 1) return items.slice(start, Math.max(start, stop));
  const taken: (string | Value)[] = [];
  for (let index = start; by > 0 ? index < stop : index > stop; index += by) taken.push(items[index]!);
  return taken;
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
    const name = lookupName(run, dict, each, at);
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
