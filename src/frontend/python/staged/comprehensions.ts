// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `[element for target in values if condition]`, and the same for a dict, a set and a generator. */
import { asyncExpression, suspends } from "./resumable.js";
import { PythonCompileError, refuse } from "../diagnostics.js";
import type { Expression, ExpressionOf, Statement } from "../syntax.js";
import { branched } from "./branches.js";
import { enter } from "./dicts.js";
import { Ended, Raised } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { evaluate, truthOf } from "./expressions.js";
import { generatorOf } from "./generators.js";
import { hasLaterCount, iteratorOf, knownLength, valuesOf } from "./iteration.js";
import { itemsOf } from "./lists.js";
import { overValues } from "./loops.js";
import { isKnownTrue } from "./operators.js";
import { iterableOrder } from "./set-order.js";
import { Scope } from "./scope.js";
import { assign } from "./targets.js";
import { Cells, DictObject, FunctionObject, ListObject, NONE, tuple, type Tuple, type Value } from "./values.js";

type Comprehension = ExpressionOf<"comprehension">;

export function comprehended(run: Evaluator, outer: Scope, at: Comprehension): Value {
  const [{ iterable }] = at.clauses as [Comprehension["clauses"][number]];
  const given = evaluate(run, outer, iterable);
  if (suspends(at)) {
    if (at.result === "generator") return asyncExpression(run, outer, at, given);
    return refuse("asynchronous comprehension outside async function", at);
  }
  const values = given.kind === "range" || hasLaterCount(given) ? given : iteratorOf(run, given, iterable);
  if (at.result === "generator") return generated(run, outer, at, values);
  const scope = new Scope(new Cells(), outer.inside, outer.module);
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
      // In an interactive frame the filters run now, without residual branches.
      if (run.live) {
        if (conditions.every((test) => isKnownTrue(run, evaluate(run, scope, test), test))) element();
      } else where(run, scope, conditions, element, fromNowOnLater);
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

/** The iterator in .0 is bound now. Every later clause belongs to the suspended frame. */
const bodies = new WeakMap<Comprehension, Statement[]>();
function generatorBody(at: Comprehension): Statement[] {
  const prior = bodies.get(at);
  if (prior) return prior;
  const { element, position } = at;
  let body: Statement[] = [
    { kind: "expression", position, value: { kind: "yield", value: element, position, isFrom: false } },
  ];
  for (let i = at.clauses.length - 1; i >= 0; i--) {
    const { target, iterable, conditions } = at.clauses[i]!;
    for (const condition of [...conditions].reverse())
      body = [{ kind: "if", condition, then: body, otherwise: [], position: condition.position }];
    const source: Expression = i ? iterable : { kind: "name", name: ".0", position: iterable.position };
    body = [{ kind: "for", target, iterable: source, body, otherwise: [], position: target.position }];
  }
  bodies.set(at, body);
  return body;
}

function generated(run: Evaluator, outer: Scope, at: Comprehension, values: Value): Value {
  const param = { name: ".0", position: at.position, annotation: undefined, standard: undefined };
  const fn = new FunctionObject(
    "<genexpr>",
    [param],
    new Map(),
    generatorBody(at),
    outer.inside,
    at,
    outer.qualified("<genexpr>"),
  );
  const source = hasLaterCount(values) ? values : iteratorOf(run, values, at.clauses[0]!.iterable);
  const scope = new Scope(new Cells([[param.name, source]]), outer.inside, outer.module, {
    callee: fn,
    self: undefined,
  });
  return generatorOf(run, scope, fn, (node, step) => run.within(fn, node, step), {
    collect: () => collected(run, scope, at, values),
    freshTuple: at.element.kind === "tuple" && at.element.elements.length > 0,
  });
}
