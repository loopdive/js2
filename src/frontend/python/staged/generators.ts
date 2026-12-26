// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Functions with `yield`: their code runs up to the next value when somebody asks for one. */
import { refuse } from "../diagnostics.js";
import { expressionsIn } from "../names.js";
import type { ExpressionOf, Node, Statement, StatementOf } from "../syntax.js";
import type { Evaluator } from "./evaluator.js";
import { evaluate, truthOf } from "./expressions.js";
import { counting, iteratorOf, valuesOf } from "./iteration.js";
import { isKnownTrue } from "./operators.js";
import type { Scope } from "./scope.js";
import { type Completion, runStatements } from "./statements.js";
import { assign } from "./targets.js";
import { type IteratorObject, NONE, type Value } from "./values.js";

type Steps = Generator<Value, Completion>;

const hasYield = (code: unknown): boolean => expressionsIn(code, "yield").length > 0;

/** `within` runs a step like any other code of the function. */
export function generatorOf(
  run: Evaluator,
  scope: Scope,
  body: readonly Statement[],
  within: <T>(at: Node, step: () => T) => T,
): IteratorObject {
  const steps = stepsOf(run, scope, body);
  let made = 0;
  return counting(run, "generator", (index, at) => {
    // The evaluation has taken a step back, whose effects would be missing now.
    if (index !== made) refuse("this use of a generator in a loop known only at run time is not supported", at);
    const { done, value } = within(at, () => steps.next());
    made++;
    return done ? undefined : (value as Value);
  });
}

function* stepsOf(run: Evaluator, scope: Scope, statements: readonly Statement[]): Steps {
  for (const statement of statements) {
    let end: Completion;
    if (hasYield(statement)) {
      run.residual.position = run.lineOf(scope, statement);
      const steps = STEPS[statement.kind as keyof typeof STEPS] as Step<Statement["kind"]> | undefined;
      end = yield* steps?.(run, scope, statement) ?? refuse(`'yield' in this statement is not supported`, statement);
    } else end = runStatements(run, scope, [statement]);
    if (end) return end;
  }
  return undefined;
}

type Step<K extends Statement["kind"]> = (run: Evaluator, scope: Scope, at: StatementOf<K>) => Steps;

const STEPS: { readonly [K in "expression" | "assign" | "if" | "while" | "for"]: Step<K> } = {
  *expression(run, scope, { value }) {
    yield* given(run, scope, value.kind === "yield" ? value : refuse("'yield' is not supported here", value));
    return undefined;
  },
  *assign(run, scope, { target, also = [], value }) {
    if (value.kind !== "yield" || value.isFrom) return refuse("'yield' is not supported here", value);
    yield* given(run, scope, value);
    // Nobody can send another value.
    for (const each of [target, ...also]) assign(run, scope, each, NONE);
    return undefined;
  },
  *if(run, scope, { condition, then, otherwise }) {
    return yield* stepsOf(run, scope, isTrue(run, scope, condition) ? then : otherwise);
  },
  *while(run, scope, { condition, body }) {
    while (isTrue(run, scope, condition)) {
      const end = yield* stepsOf(run, scope, body);
      if (end === "break") break;
      if (typeof end === "object") return end;
    }
    return undefined;
  },
  *for(run, scope, { target, iterable, body }) {
    for (const value of valuesOf(iteratorOf(run, evaluate(run, scope, iterable), iterable), iterable)) {
      assign(run, scope, target, value);
      const end = yield* stepsOf(run, scope, body);
      if (end === "break") break;
      if (typeof end === "object") return end;
    }
    return undefined;
  },
};

const isTrue = (run: Evaluator, scope: Scope, condition: StatementOf<"if">["condition"]): boolean =>
  isKnownTrue(run, truthOf(run, scope, condition), condition);

function* given(run: Evaluator, scope: Scope, { isFrom, value }: ExpressionOf<"yield">): Generator<Value, void> {
  const all = evaluate(run, scope, value);
  if (isFrom) yield* valuesOf(iteratorOf(run, all, value), value);
  else yield all;
}
