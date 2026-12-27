// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The sum of no floats is the integer 0 in Python, but compiled code only knows one type for it: such a sum has to fail. */
import { edited } from "../../annotating/annotated.js";
import type { Expression, Statement } from "../../syntax.js";
import { OWN } from "./crossing-code.js";
import { nameNode, nodesOf } from "./names.js";
import { Unfit } from "./unfit.js";

/** Answers 0 for a length that is not 0. */
export const STARTED = `${OWN}started`;

/** `code` with `sum(items, started(len(items)))` for `sum(items)`, if there are floats at all. */
export function withStartedSums(code: readonly Statement[]): readonly Statement[] {
  if (!canHaveFloats(code)) return code;
  const sums = nodesOf(code, "call").filter(({ callee }) => callee.kind === "name" && callee.name === "sum");
  const edits = new Map<object, object>();
  for (const sum of sums) {
    const [items] = sum.args;
    if (sum.args.length !== 1 || !items) throw new Unfit("a sum with a start");
    const args = [items, calling(STARTED, calling("len", counted(items)))];
    edits.set(sum, { args });
  }
  return edited(code, edits);
}

const canHaveFloats = (code: readonly Statement[]): boolean =>
  nodesOf(code, "float", "import").length > 0 ||
  // Also in annotations.
  nodesOf(code, "name").some(({ name }) => name === "float") ||
  nodesOf(code, "arithmetic", "augmented").some(({ operator }) => operator === "/" || operator === "**");

/** Something with as many elements as `items`, whose code can run twice. */
function counted(items: Expression): Expression {
  if (items.kind === "comprehension") {
    const [clause, ...more] = items.clauses;
    if (!more.length && !clause!.conditions.length) return counted(clause!.iterable);
  }
  const source = items.kind === "attribute" ? items.object : items;
  if (source.kind === "name") return items;
  throw new Unfit("a sum that can be one of nothing");
}

const calling = (name: string, argument: Expression): Expression => ({
  kind: "call",
  callee: nameNode(name, argument),
  args: [argument],
  keywords: [],
  position: argument.position,
});
