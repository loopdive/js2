// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `sorted`, `list.sort` and `key=`. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { raise } from "./errors.js";
import { type Evaluator, positional } from "./evaluator.js";
import { commonType, elementOf, knownItems, madeLater, readExpression, type Sequence } from "./lists.js";
import { comparison, isKnownTrue } from "./operators.js";
import { type Arguments, bool, isScalar, ListObject, NONE, typeName, type Value } from "./values.js";

/** What `key=` makes of a value that is compared. */
export function keyBy(run: Evaluator, keywords: Arguments["keywords"], at: Node): (value: Value) => Value {
  const key = keywords.get("key") ?? NONE;
  if (key.kind === "none") return (value) => value;
  return (value) => run.call(key, positional(value), at);
}

function sortedItems(
  run: Evaluator,
  items: readonly Value[],
  keywords: Arguments["keywords"],
  at: Node,
): readonly Value[] {
  const keyOf = keyBy(run, keywords, at);
  const isReversed = isKnownTrue(run, keywords.get("reverse") ?? bool(false), at);
  const isBefore = (left: Value, right: Value) => isKnownTrue(run, comparison(run, "<", left, right, at), at);
  const entries = items.map((value) => ({ value, key: keyOf(value) }));
  if (entries.some(({ key }) => key.kind === "float" && Number.isNaN(key.value)))
    return refuse("the order of values with a NaN is not supported", at);
  // Turned round before and after, equal values keep their order.
  if (isReversed) entries.reverse();
  entries.sort(({ key: left }, { key: right }) => (isBefore(left, right) ? -1 : isBefore(right, left) ? 1 : 0));
  if (isReversed) entries.reverse();
  return entries.map(({ value }) => value);
}

/** A key function can make distinct set elements tie, so their iteration order matters. */
export const hasKeyFunction = (keywords: Arguments["keywords"]): boolean =>
  (keywords.get("key") ?? NONE).kind !== "none";

/** Whether only the run knows the order of `sequence`. */
function hasLaterOrder(sequence: Sequence, keywords: Arguments["keywords"], at: Node): boolean {
  const items = knownItems(sequence);
  const hasKey = hasKeyFunction(keywords);
  if (items) return !hasKey && commonType(items) !== undefined && items.some(({ kind }) => kind === "dynamic");
  return hasKey ? refuse("a key for items known only at run time is not supported", at) : true;
}

function reverseLater({ residual }: Evaluator, keywords: Arguments["keywords"], at: Node) {
  const isReversed = keywords.get("reverse") ?? bool(false);
  if (!isScalar(isReversed)) return refuse(`'reverse' as a ${typeName(isReversed)} is not supported`, at);
  return [{ name: "reverse", value: residual.of(isReversed) }];
}

/** A new list with the items of `sequence` in their order. */
export function sorted(run: Evaluator, sequence: Sequence, keywords: Arguments["keywords"], at: Node): ListObject {
  if (!hasLaterOrder(sequence, keywords, at))
    return new ListObject(sortedItems(run, knownItems(sequence)!, keywords, at));
  const { residual } = run;
  const args = [readExpression(run, sequence, at)];
  const callee = residual.name("sorted");
  const call = residual.make({ kind: "call", callee, args, keywords: reverseLater(run, keywords, at) });
  return new ListObject(residual.holdList(elementOf(sequence)!, call));
}

/** The order changes in `list` itself, which a loop can go over. */
export function sort(run: Evaluator, list: ListObject, keywords: Arguments["keywords"], at: Node): Value {
  if (hasLaterOrder(list, keywords, at)) {
    const { residual } = run;
    const object = residual.of(madeLater(run, list, at));
    const call = residual.callMethod(object, "sort", [], reverseLater(run, keywords, at));
    residual.emit({ kind: "expression", value: call });
  } else {
    const before = [...list.known!];
    const after = sortedItems(run, before, keywords, at);
    const { known } = list;
    if (known?.length !== before.length || before.some((value, place) => value !== known[place]))
      raise("ValueError", "list modified during sort", at);
    run.heap.change(list, (items) => after.forEach((value, place) => (items[place] = value)));
  }
  return NONE;
}
