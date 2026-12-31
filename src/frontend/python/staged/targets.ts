// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Assignments. */
import { refuse } from "../diagnostics.js";
import type { Expression } from "../syntax.js";
import { attributeOf, deleteAttribute, setAttribute } from "./attributes.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { evaluate } from "./expressions.js";
import { keyName, missingKey } from "./dicts.js";
import { indexOf, itemOf, position, setItem } from "./items.js";
import type { Scope } from "./scope.js";
import { isNumber, ListObject, typeName, type Value } from "./values.js";

export function assign(run: Evaluator, scope: Scope, target: Expression, value: Value): void {
  switch (target.kind) {
    case "tuple":
    case "list": {
      const { elements } = target;
      if (isNumber(value) || value.kind === "none")
        raise("TypeError", `cannot unpack non-iterable ${typeName(value)} object`, target);
      const items = run.iterate(value, target);
      const rest = elements.findIndex(({ kind }) => kind === "starred");
      const extra = items.length - elements.length;
      if (rest < 0 ? extra : extra < -1) raise("ValueError", countText(elements.length, extra, rest >= 0), target);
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
        write: (value) => run.heap.set(scope.target(target.name), target.name, value),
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

const countText = (count: number, extra: number, hasRest: boolean): string =>
  extra > 0
    ? `too many values to unpack (expected ${count})`
    : `not enough values to unpack (expected ${hasRest ? `at least ${count - 1}` : count}, got ${count + extra})`;

export function remove(run: Evaluator, scope: Scope, target: Expression): void {
  if (target.kind === "name") {
    // Raises for a name without a value.
    evaluate(run, scope, target);
    if (!scope.target(target.name).has(target.name)) raise("NameError", `name '${target.name}' is not defined`, target);
    run.heap.delete(scope.target(target.name), target.name);
    return;
  }
  if (target.kind !== "attribute" && target.kind !== "index") refuse("'del' of this is not supported", target);
  const object = evaluate(run, scope, target.object);
  if (target.kind === "attribute") {
    deleteAttribute(run, object, target.name, target);
    return;
  }
  const index = evaluate(run, scope, target.index);
  if (object.kind === "list" && index.kind !== "slice") {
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
  const key = keyName(index, target);
  if (!object.cells.has(key)) missingKey(run, index, target);
  run.heap.delete(object.cells, key);
}
