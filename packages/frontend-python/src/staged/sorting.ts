// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `sorted`, `list.sort` and `key=`. */
import { refuse } from "../diagnostics.js";
import type { Expression, Node } from "../syntax.js";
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

/** Only move self-contained unary expressions into the typed sorting loop.
 * Calling the key on a sample value would run user code early or more than once. */
function closedKey(expr: Expression, parameter: string): boolean {
  switch (expr.kind) {
    case "name":
      return expr.name === parameter;
    case "int":
    case "float":
    case "bool":
    case "str":
      return true;
    case "negate":
    case "plus":
    case "not":
      return closedKey(expr.operand, parameter);
    case "arithmetic":
      return closedKey(expr.left, parameter) && closedKey(expr.right, parameter);
    case "comparison":
      return expr.operands.every((x) => closedKey(x, parameter));
    default:
      return false;
  }
}

export function keyExpression(run: Evaluator, key: Value, sequence: Sequence, at: Node): Expression | undefined {
  const { residual } = run;
  const unary = (name: string, body: Expression) =>
    residual.make({
      kind: "lambda",
      parameters: [{ name, position: at.position, annotation: undefined, standard: undefined }],
      body,
    });
  if (key.kind === "function" && !key.isAsync && key.parameters.length === 1 && key.body.length === 1) {
    const p = key.parameters[0]!;
    const ret = key.body[0]!;
    if (!p.rest && p.only !== "keyword" && ret.kind === "return" && ret.value && closedKey(ret.value, p.name))
      return unary(p.name, ret.value);
  }
  if (key.kind !== "builtin" || run.builtins.get(key.name) !== key) return;
  const type = elementOf(sequence);
  if ((key.name === "abs" && (type === "int" || type === "float")) || (key.name === "len" && type === "str"))
    return unary("item", residual.call(key.name, [residual.name("item")]));
}

/** Return the keywords for a residual sort, or leave a known order to the evaluator. */
function laterKeywords(run: Evaluator, sequence: Sequence, keywords: Arguments["keywords"], at: Node) {
  const items = knownItems(sequence);
  if (items && (!items.some(({ kind }) => kind === "dynamic") || commonType(items) === undefined)) return;
  const key = keywords.get("key") ?? NONE;
  const args = [];
  if (key.kind !== "none") {
    const value = keyExpression(run, key, sequence, at);
    if (!value) {
      if (items) return;
      return refuse("a key for items known only at run time is not supported", at);
    }
    args.push({ name: "key", value });
  }
  const reverse = keywords.get("reverse") ?? bool(false);
  if (!isScalar(reverse)) return refuse(`'reverse' as a ${typeName(reverse)} is not supported`, at);
  args.push({ name: "reverse", value: run.residual.of(reverse) });
  return args;
}

/** A new list with the items of `sequence` in their order. */
export function sorted(run: Evaluator, sequence: Sequence, keywords: Arguments["keywords"], at: Node): ListObject {
  const later = laterKeywords(run, sequence, keywords, at);
  if (!later) return new ListObject(sortedItems(run, knownItems(sequence)!, keywords, at));
  const { residual } = run;
  const args = [readExpression(run, sequence, at)];
  const callee = residual.name("sorted");
  const call = residual.make({ kind: "call", callee, args, keywords: later });
  return new ListObject(residual.holdList(elementOf(sequence)!, call));
}

/** The order changes in `list` itself, which a loop can go over. */
export function sort(run: Evaluator, list: ListObject, keywords: Arguments["keywords"], at: Node): Value {
  const later = laterKeywords(run, list, keywords, at);
  if (later) {
    const { residual } = run;
    const object = residual.of(madeLater(run, list, at));
    const call = residual.callMethod(object, "sort", [], later);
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
