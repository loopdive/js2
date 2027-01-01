// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Assignments. */
import { refuse } from "../diagnostics.js";
import type { Expression } from "../syntax.js";
import { attributeOf, deleteAttribute, setAttribute } from "./attributes.js";
import { raise, Raised } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { evaluate } from "./expressions.js";
import { lookupName, missingKey } from "./dicts.js";
import { iteratorOf } from "./iteration.js";
import { indexIn } from "./indices.js";
import { writeBuffer } from "./buffers.js";
import { changeSlice, indexOf, itemOf, position, setItem } from "./items.js";
import type { Scope } from "./scope.js";
import { bytes, isNumber, ListObject, typeName, type Value } from "./values.js";

export function assign(run: Evaluator, scope: Scope, target: Expression, value: Value): void {
  switch (target.kind) {
    case "tuple":
    case "list": {
      const { elements } = target;
      const rest = elements.findIndex(({ kind }) => kind === "starred");
      const items = unpack(run, value, target, elements.length, rest >= 0);
      const extra = items.length - elements.length;

      elements.forEach((element, index) => {
        if (element.kind === "starred")
          assign(run, scope, element.value, new ListObject(items.slice(index, index + extra + 1)));
        else assign(run, scope, element, items[rest >= 0 && index > rest ? index + extra : index]!);
      });
      return;
    }
    default:
      reference(run, scope, target).write(value);
  }
}

/** A place whose parts are evaluated once, however often it is read or written. */
export function reference(
  run: Evaluator,
  scope: Scope,
  target: Expression,
): { readonly read: () => Value; readonly write: (value: Value) => void } {
  switch (target.kind) {
    case "name":
      return {
        read: () => evaluate(run, scope, target),
        write: (value) => scope.assign(run.heap, target.name, value),
      };
    case "attribute": {
      const object = evaluate(run, scope, target.object);
      return {
        read: () => attributeOf(run, object, target.name, target),
        write: (value) => setAttribute(run, object, target.name, value, target),
      };
    }
    case "index": {
      const object = evaluate(run, scope, target.object);
      const index = evaluate(run, scope, target.index);
      return {
        read: () => itemOf(run, object, index, target),
        write: (value) => setItem(run, object, index, value, target),
      };
    }
    default:
      return refuse("an assignment to this is not supported", target);
  }
}

/** Fixed-arity unpack consumes at most one extra item, even from an infinite source.
 * CPython only reports the actual excess count for an exact list, tuple or dict. */
export function unpack(run: Evaluator, value: Value, at: Expression, count: number, rest: boolean): readonly Value[] {
  if (isNumber(value) || value.kind === "none")
    raise("TypeError", `cannot unpack non-iterable ${typeName(value)} object`, at);
  const exact = value.kind === "tuple" || value.kind === "list" || value.kind === "dict";
  let items: readonly Value[];
  try {
    if (rest || exact) items = run.iterate(value, at);
    else {
      const iterator = iteratorOf(run, value, at);
      const taken: Value[] = [];
      while (taken.length <= count) {
        const item = iterator.next(at);
        if (!item) break;
        taken.push(item);
      }
      items = taken;
    }
  } catch (error) {
    if (!(error instanceof Raised) || error.exception !== "TypeError" || error.at !== at) throw error;
    const type = value.kind === "instance" ? value.type : value.kind === "class" ? value.metaclass : undefined;
    if (type?.find("__iter__") || type?.find("__getitem__") || value.kind === "iterator") throw error;
    return raise("TypeError", `cannot unpack non-iterable ${typeName(value)} object`, at);
  }
  const minimum = rest ? count - 1 : count;
  if (items.length < minimum)
    raise(
      "ValueError",
      `not enough values to unpack (expected ${rest ? "at least " : ""}${minimum}, got ${items.length})`,
      at,
    );
  if (!rest && items.length > count)
    raise("ValueError", `too many values to unpack (expected ${count}${exact ? ", got " + items.length : ""})`, at);
  return items;
}

export function remove(run: Evaluator, scope: Scope, target: Expression): void {
  if (target.kind === "name") {
    // Raises for a name without a value.
    evaluate(run, scope, target);
    if (!scope.remove(run.heap, target.name)) raise("NameError", `name '${target.name}' is not defined`, target);
    return;
  }
  if (target.kind !== "attribute" && target.kind !== "index") refuse("'del' of this is not supported", target);
  const object = evaluate(run, scope, target.object);
  if (target.kind === "attribute") {
    deleteAttribute(run, object, target.name, target);
    return;
  }
  const index = evaluate(run, scope, target.index);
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
    if (index.kind === "slice") {
      changeSlice(run, object, indexIn(run, index, target) as typeof index, target);
      return;
    }
    const key = indexOf(run, index, target);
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
