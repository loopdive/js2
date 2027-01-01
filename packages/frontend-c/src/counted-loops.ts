// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The passes of a loop that counts from one known number to another. */
import { type Constant, constantOf, type NamedConstants, nonzero } from "./constants.js";
import type { Expression, Statement, Variable } from "./syntax.js";
import { changedLocal, deepMap, nodesOf, type SyntaxMap, type SyntaxNode } from "./syntax-walk.js";
import { INT } from "./types.js";

type Loop = Extract<Statement, { kind: "for" }>;

/** The variable that the loop counts with, if only the loop's head changes it and only its head ends the loop. */
export function counterOf({ first, step, body }: Loop): Variable | undefined {
  if (first?.kind !== "declaration" || first.variables.length !== 1) return undefined;
  const [counter] = first.variables as [Variable];
  const { local, type } = counter;
  if (type.kind !== "integer" || !step || changedLocal(step) !== local) return undefined;
  const mayDiffer = (node: SyntaxNode): boolean =>
    node.kind === "break" ||
    node.kind === "continue" ||
    changedLocal(node) === local ||
    // It is one variable in all passes.
    (node.kind === "declaration" && node.variables.some(({ storage }) => storage === "static"));
  return nodesOf([body]).some(mayDiffer) ? undefined : counter;
}

/** The body of the loop once for each number, with the number in the place of the counter; undefined for more than `most`. */
export function passesOf(loop: Loop, most: number, constants: NamedConstants): readonly Statement[] | undefined {
  const { condition, step, body, position } = loop;
  const counter = counterOf(loop);
  if (!counter || !condition || counter.initializer?.kind === "list") return undefined;
  const { local, type, initializer } = counter;
  const numberOf = (value: Expression | undefined): Constant | undefined =>
    value && constantOf({ kind: "cast", type, value, position }, constants);
  const passes: Statement[] = [];
  for (let number = numberOf(initializer); number; ) {
    const known = withNumber(local!, number);
    const goesOn = constantOf(known.expression(condition), constants);
    if (!goesOn) return undefined;
    if (!nonzero(goesOn.value)) return passes;
    if (passes.push(known.statement(body)) > most) return undefined;
    number = numberOf(known.expression(resultOf(step!)));
  }
  return undefined;
}

const withNumber = (local: string, number: Constant): SyntaxMap =>
  deepMap((node) =>
    node.kind === "name" && node.local === local ? { ...number, kind: "number", position: node.position } : undefined,
  );

/** What an expression that changes a variable gives it. */
function resultOf(change: Expression): Expression {
  const { position } = change;
  if (change.kind === "step") {
    const one: Expression = { kind: "number", type: INT, value: 1n, position };
    return { kind: "binary", operator: change.operator, left: change.target, right: one, position };
  }
  if (change.kind !== "assign") return change;
  const { operator, target, value } = change;
  return operator ? { kind: "binary", operator, left: target, right: value, position } : value;
}
