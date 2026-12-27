// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The order of values that the evaluation knows. */
import type { Node } from "../syntax.js";
import { type Evaluator, positional } from "./evaluator.js";
import { comparison, isKnownTrue } from "./operators.js";
import { type Arguments, bool, NONE, type Value } from "./values.js";

/** What `key=` makes of a value that is compared. */
export function keyBy(run: Evaluator, keywords: Arguments["keywords"], at: Node): (value: Value) => Value {
  const key = keywords.get("key") ?? NONE;
  if (key.kind === "none") return (value) => value;
  return (value) => run.call(key, positional(value), at);
}

export function sortedItems(
  run: Evaluator,
  items: readonly Value[],
  keywords: Arguments["keywords"],
  at: Node,
): readonly Value[] {
  const keyOf = keyBy(run, keywords, at);
  const isReversed = isKnownTrue(run, keywords.get("reverse") ?? bool(false), at);
  const isBefore = (left: Value, right: Value) =>
    isKnownTrue(run, comparison(run, isReversed ? ">" : "<", left, right, at), at);
  const entries = items.map((value) => ({ value, key: keyOf(value) }));
  entries.sort(({ key: left }, { key: right }) => (isBefore(left, right) ? -1 : isBefore(right, left) ? 1 : 0));
  return entries.map(({ value }) => value);
}
