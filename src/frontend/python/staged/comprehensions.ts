// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `[element for target in values if condition]`, and the same for a dict, a set and a generator. */
import { asyncExpression, suspends } from "./resumable.js";
import { PythonCompileError, refuse } from "../diagnostics.js";
import type { Expression, ExpressionOf, Node } from "../syntax.js";
import { branched } from "./branches.js";
import { enter } from "./dicts.js";
import { Ended, Raised } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { evaluate, truthOf } from "./expressions.js";
import { hasLaterCount, iteratorOf, knownLength, valuesOf } from "./iteration.js";
import { itemsOf } from "./lists.js";
import { overValues } from "./loops.js";
import { isKnownTrue } from "./operators.js";
import { iterableOrder } from "./set-order.js";
import { Scope } from "./scope.js";
import { assign } from "./targets.js";
import {
  bool,
  Cells,
  DictObject,
  int,
  IteratorObject,
  ListObject,
  NONE,
  tuple,
  type Tuple,
  type Value,
} from "./values.js";

type Comprehension = ExpressionOf<"comprehension">;

export function comprehended(run: Evaluator, outer: Scope, at: Comprehension): Value {
  const scope = new Scope(new Cells(), outer.inside, outer.module);
  const [{ iterable }] = at.clauses as [Comprehension["clauses"][number]];
  const given = evaluate(run, outer, iterable);
  if (suspends(at)) {
    if (at.result === "generator") return asyncExpression(run, outer, at, given);
    return refuse("asynchronous comprehension outside async function", at);
  }
  const values = given.kind === "range" || hasLaterCount(given) ? given : iteratorOf(run, given, iterable);
  if (at.result === "generator") return generated(run, scope, at, values);
  const elements = collected(run, scope, at, values);
  if (at.result === "list") return elements;
  const made = new DictObject(at.key ? "dict" : "set");
  for (const entry of itemsOf(elements, at)) {
    const [key, value] = at.key ? (entry as Tuple).items : [entry, NONE];
    enter(made, key!, value!, at, run);
  }
  if (!at.key) iterableOrder(run, made, at);
  return made;
}

/** A list of the elements, for a dict tuples of key and value. It can depend on the run how many there are. */
function collected(run: Evaluator, scope: Scope, at: Comprehension, outermost: Value): ListObject {
  const items: Value[] = [];
  /** What the elements go into as soon as the run decides about one. */
  let made: ListObject | undefined;
  const fromNowOnLater = (): ListObject => (made ??= new ListObject(items));

  const inClause = (depth: number, values: Value): void => {
    const { target, conditions, iterable } = at.clauses[depth]!;
    const next = at.clauses[depth + 1];
    const element = (): void => {
      if (next) {
        inClause(depth + 1, evaluate(run, scope, next.iterable));
        return;
      }
      const key = at.key && evaluate(run, scope, at.key);
      const last = evaluate(run, scope, at.element);
      const value = key ? tuple([key, last]) : last;
      if (made) run.callMethod(made, "append", [value], at);
      else items.push(value);
    };
    const pass = (value: Value): undefined => {
      assign(run, scope, target, value);
      where(run, scope, conditions, element, fromNowOnLater);
    };
    /** The first element once more, without a trace. */
    const tryFirst = (first: Value): void => {
      const before = { made, count: items.length };
      try {
        pass(first);
      } finally {
        ({ made } = before);
        items.length = before.count;
      }
    };
    if (hasLaterCount(values) || staysLoop(run, values, tryFirst)) {
      fromNowOnLater();
      overValues(run, values, iterable, pass);
    } else for (const value of valuesOf(iteratorOf(run, values, iterable), iterable)) pass(value);
  };
  inClause(0, outermost);
  return made ?? new ListObject(items);
}

/** Up to so many elements are made one by one, so that the evaluation knows each. */
const MOST_KNOWN = 32;

/** Whether the elements for a long range are for a loop of the residual program: the first one leaves code. */
function staysLoop(run: Evaluator, values: Value, tryFirst: (value: Value) => void): boolean {
  if (!run.hasLaterLists || values.kind !== "range" || knownLength(values)! <= MOST_KNOWN) return false;
  const mark = run.heap.mark();
  try {
    return run.residual.inside(() => tryFirst(values.start)).length > 0;
  } catch (error) {
    // The first element itself says so again.
    if (error instanceof PythonCompileError || error instanceof Raised || error instanceof Ended) return false;
    throw error;
  } finally {
    run.heap.undoTo(mark);
  }
}

/** Do `then` if all `conditions` hold; `beforeChoice` comes before code that the run decides about. */
function where(
  run: Evaluator,
  scope: Scope,
  [condition, ...others]: readonly Expression[],
  then: () => void,
  beforeChoice: () => void,
): void {
  if (!condition) {
    then();
    return;
  }
  const holds = truthOf(run, scope, condition);
  if (holds.kind !== "bool") beforeChoice();
  const rest = (): void => where(run, scope, others, then, beforeChoice);
  branched(
    run,
    holds,
    rest,
    () => {},
    condition,
    () => undefined,
  );
}

/** The elements, each made when it is asked for, because the program can stop asking. */
function generated(run: Evaluator, scope: Scope, at: Comprehension, outermost: Value): IteratorObject {
  const isLater = hasLaterCount(outermost);
  // The iterators of the clauses that run, by their number, and that of the innermost one: none has ended it.
  const state = new Cells([
    ["depth", int(0)],
    ["isNew", bool(true)],
  ]);
  if (!isLater) state.set("0", iteratorOf(run, outermost, at.clauses[0]!.iterable));
  const last = at.clauses.length - 1;
  const goTo = (depth: number): void => run.heap.set(state, "depth", int(depth));
  const next = (node: Node): Value | undefined => {
    const start = state.get("depth")!;
    if (start.kind !== "int") return refuse("the position of this generator is known only at run time", node);
    let depth = start.value;
    if (isLater && depth >= 0) return refuse("a generator over values known only at run time", node);
    run.heap.set(state, "isNew", bool(false));
    while (depth >= 0) {
      const { target, conditions } = at.clauses[depth]!;
      const value = (state.get(String(depth)) as IteratorObject).next(at.clauses[depth]!.iterable);
      if (!value) {
        goTo(--depth);
        continue;
      }
      assign(run, scope, target, value);
      if (!conditions.every((condition) => isKnownTrue(run, evaluate(run, scope, condition), condition))) continue;
      if (depth === last) return evaluate(run, scope, at.element);
      const { iterable } = at.clauses[depth + 1]!;
      goTo(++depth);
      run.heap.set(state, String(depth), iteratorOf(run, evaluate(run, scope, iterable), iterable));
    }
    return undefined;
  };
  const all = (node: Node): ListObject => {
    const isNew = state.get("isNew")!;
    if (isNew.kind !== "bool" || !isNew.value) return new ListObject([...valuesOf(elements, node)]);
    run.heap.set(state, "isNew", bool(false));
    goTo(-1);
    return collected(run, scope, at, outermost);
  };
  const elements: IteratorObject = new IteratorObject("generator", next, undefined, all);
  return elements;
}
