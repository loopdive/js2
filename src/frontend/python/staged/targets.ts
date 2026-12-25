// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Assignments. */
import { refuse } from "../diagnostics.js";
import type { Expression } from "../syntax.js";
import { setAttribute } from "./attributes.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { evaluate } from "./expressions.js";
import { keyName } from "./functions.js";
import { setItem } from "./items.js";
import type { Scope } from "./scope.js";
import { type Cells, ListObject, type Value } from "./values.js";

export function assign(run: Evaluator, scope: Scope, target: Expression, value: Value): void {
  switch (target.kind) {
    case "name":
      run.heap.set(scope.target(target.name), target.name, value);
      return;
    case "attribute":
      setAttribute(run, evaluate(run, scope, target.object), target.name, value, target);
      return;
    case "index":
      setItem(run, evaluate(run, scope, target.object), evaluate(run, scope, target.index), value, target);
      return;
    case "tuple":
    case "list": {
      const { elements } = target;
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
      refuse("an assignment to this is not supported", target);
  }
}

const countText = (count: number, extra: number, hasRest: boolean): string =>
  extra > 0
    ? `too many values to unpack (expected ${count})`
    : `not enough values to unpack (expected ${hasRest ? `at least ${count - 1}` : count}, got ${count + extra})`;

const absent = ({ kind }: Expression, name: string): readonly [string, string] =>
  kind === "index"
    ? ["KeyError", name]
    : kind === "name"
      ? ["NameError", `name '${name}' is not defined`]
      : ["AttributeError", name];

export function remove(run: Evaluator, scope: Scope, target: Expression): void {
  const [cells, name] = place(run, scope, target);
  if (!cells.has(name)) raise(...absent(target, name), target);
  run.heap.delete(cells, name);
}

function place(run: Evaluator, scope: Scope, target: Expression): readonly [Cells, string] {
  if (target.kind === "name") return [scope.target(target.name), target.name];
  if (target.kind === "attribute" || target.kind === "index") {
    const object = evaluate(run, scope, target.object);
    if (target.kind === "attribute" && object.kind === "instance") return [object.cells, target.name];
    if (target.kind === "index" && object.kind === "dict")
      return [object.cells, keyName(evaluate(run, scope, target.index), target)];
  }
  return refuse("'del' of this is not supported", target);
}
