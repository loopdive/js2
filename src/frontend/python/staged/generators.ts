// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Functions with `yield`: their code runs up to the next value when somebody asks for one. */
import { PythonCompileError, refuse } from "../diagnostics.js";
import { expressionsIn } from "../names.js";
import type { Expression, Node, Statement, StatementOf } from "../syntax.js";
import { raise, Raised } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { handling } from "./exceptions.js";
import { evaluate, truthOf } from "./expressions.js";
import { counting, iteratorOf, valuesOf } from "./iteration.js";
import { isKnownTrue } from "./operators.js";
import type { Scope } from "./scope.js";
import type { Completion } from "./completions.js";
import { runStatements } from "./statements.js";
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
  let isRunning = false;
  let refused: PythonCompileError | undefined;
  return counting(run, "generator", (index, at) => {
    // The evaluation has taken a step back, whose effects would be missing now.
    if (index !== made) refuse("this use of a generator in a loop known only at run time is not supported", at);
    if (refused) throw refused;
    if (isRunning) raise("ValueError", "generator already executing", at);
    isRunning = true;
    try {
      const { done, value } = within(at, () => steps.next());
      made++;
      return done ? undefined : (value as Value);
    } catch (error) {
      if (error instanceof PythonCompileError) refused = error;
      if (error instanceof Raised && error.exception === "StopIteration")
        raise("RuntimeError", "generator raised StopIteration", at);
      throw error;
    } finally {
      isRunning = false;
    }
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
    if (typeof end === "object" && end.kind === "mixed")
      refuse("the end of a generator on a condition known only at run time is not supported", statement);
    if (end) return end;
  }
  return undefined;
}

type Step<K extends Statement["kind"]> = (run: Evaluator, scope: Scope, at: StatementOf<K>) => Steps;

const STEPS: { readonly [K in "expression" | "assign" | "if" | "while" | "for" | "try"]: Step<K> } = {
  *expression(run, scope, { value }) {
    if (value.kind === "yield" && value.isFrom && value.value)
      yield* valuesOf(iteratorOf(run, evaluate(run, scope, value.value), value), value);
    else yield given(run, scope, value);
    return undefined;
  },
  *assign(run, scope, { target, also = [], value }) {
    yield given(run, scope, value);
    // Nobody can send another value.
    for (const each of [target, ...also]) assign(run, scope, each, NONE);
    return undefined;
  },
  *try(run, scope, at) {
    if (at.last.length || at.otherwise.length || hasYield(at.handlers))
      return refuse("a generator only supports yield in a try body without else or finally", at);
    const steps = stepsOf(run, scope, at.body);
    for (;;) {
      let yielded: Value | undefined;
      // Suspend outside the handler so exceptions in the caller cannot enter this try.
      const end = handling(run, scope, at, () => {
        const step = steps.next();
        if (step.done) return step.value;
        yielded = step.value;
        return undefined;
      });
      if (!yielded) return end;
      yield yielded;
    }
  },
  *if(run, scope, { condition, then, otherwise }) {
    return yield* stepsOf(run, scope, isTrue(run, scope, condition) ? then : otherwise);
  },
  *while(run, scope, { condition, body, otherwise }) {
    while (isTrue(run, scope, condition)) {
      run.live?.proceed(condition);
      const end = yield* stepsOf(run, scope, body);
      if (end === "break") return undefined;
      if (typeof end === "object") return end;
    }
    return yield* stepsOf(run, scope, otherwise);
  },
  *for(run, scope, { target, iterable, body, otherwise }) {
    for (const value of valuesOf(iteratorOf(run, evaluate(run, scope, iterable), iterable), iterable)) {
      assign(run, scope, target, value);
      const end = yield* stepsOf(run, scope, body);
      if (end === "break") return undefined;
      if (typeof end === "object") return end;
    }
    return yield* stepsOf(run, scope, otherwise);
  },
};

const isTrue = (run: Evaluator, scope: Scope, condition: StatementOf<"if">["condition"]): boolean =>
  isKnownTrue(run, truthOf(run, scope, condition), condition);

function given(run: Evaluator, scope: Scope, at: Expression): Value {
  if (at.kind !== "yield" || at.isFrom) return refuse("'yield' is not supported here", at);
  return at.value ? evaluate(run, scope, at.value) : NONE;
}
