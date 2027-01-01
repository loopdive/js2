// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The same suspension mechanism drives def with yield, async def and asynchronous generators. */
import { refuse } from "../diagnostics.js";
import type { Node, Statement, StatementOf } from "../syntax.js";
import { contextMethods } from "./attributes.js";
import type { Completion } from "./completions.js";
import { raise, Raised } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { crossedFrame, tracebackOf } from "./tracebacks.js";
import { catches, contained, exceptionOf, whileHandling } from "./exceptions.js";
import { iteratorOf, MAX_PASSES } from "./iteration.js";
import { matcher } from "./patterns.js";
import { isKnownTrue, operated } from "./operators.js";
import { resolving, suspends, asyncIterator, asyncNext } from "./resumable.js";
import type { Scope } from "./scope.js";
import { runStatements, changedInPlace } from "./statements.js";
import { awaitValue } from "./delegation.js";
import { Captured } from "./expressions.js";
import { Machine, type Steps, type Within } from "./suspension.js";
import { assign, reference } from "./targets.js";
import { type FunctionObject, ListObject, NONE, type Value } from "./values.js";

export function generatorOf(
  run: Evaluator,
  scope: Scope,
  fn: FunctionObject,
  within: Within,
  expression?: { collect: () => ListObject; freshTuple: boolean },
): Value {
  const flavor = fn.isAsync ? (fn.facts.isGenerator ? "async_generator" : "coroutine") : "generator";
  function* execute(): Steps {
    const end = yield* block(machine, scope, fn.body);
    return typeof end === "object" && end.kind === "return" ? end.value : NONE;
  }
  const machine = new Machine(run, flavor, execute(), within, fn, scope);
  if (!expression) return machine.object();
  const all = (node: Node): ListObject => {
    if (machine.started) return new ListObject(run.iterate(iterator, node));
    const result = machine.advance(node, NONE, undefined, expression.collect);
    if (!result.done || result.value.kind !== "list") return refuse("incomplete generator collection", node);
    return result.value;
  };
  const iterator = machine.iterator(flavor, all, expression.freshTuple);
  return iterator;
}

type Code = Steps<Completion>;
function* block(machine: Machine, scope: Scope, body: readonly Statement[]): Code {
  const { run } = machine;
  for (const at of body) {
    let end: Completion;
    if (!suspends(at)) end = runStatements(run, scope, [at]);
    else {
      run.residual.position = run.lineOf(scope, at);
      try {
        end = yield* statement(machine, scope, at);
      } catch (error) {
        if (error instanceof Raised) crossedFrame(error, scope, at);
        throw error;
      }
    }
    if (typeof end === "object" && end.kind === "mixed")
      return refuse("the end of a suspended function depends on a runtime condition", at);
    if (end) return end;
  }
  return undefined;
}

function* statement(machine: Machine, scope: Scope, at: Statement): Code {
  const { run } = machine;
  switch (at.kind) {
    case "expression":
      if (at.value.kind === "yield" && !at.value.isFrom && !suspends(at.value.value)) machine.standaloneYield = at;
      yield* resolving(machine, scope, at.value);
      return;
    case "assert": {
      const value = yield* resolving(machine, scope, at.condition);
      const condition = new Captured(at.condition.position, value);
      const message =
        at.message && suspends(at.message) && !isKnownTrue(run, value, at)
          ? new Captured(at.message.position, yield* resolving(machine, scope, at.message))
          : at.message;
      return runStatements(run, scope, [{ ...at, condition, message }]);
    }
    case "return":
      return { kind: "return", value: at.value ? yield* resolving(machine, scope, at.value) : NONE };
    case "assign": {
      const value = yield* resolving(machine, scope, at.value);
      for (const target of [at.target, ...(at.also ?? [])]) assign(run, scope, target, value);
      return;
    }
    case "augmented": {
      const place = reference(run, scope, at.target);
      const old = place.read();
      const value = yield* resolving(machine, scope, at.value);
      place.write(
        changedInPlace(run, at.operator, old, value, at) ??
          operated(run, at.operator, old, value, at, at.operator + "="),
      );
      return;
    }
    case "match": {
      const subject = yield* resolving(machine, scope, at.subject);
      const match = matcher<boolean>(run, scope, subject, (test, yes, no, site) =>
        isKnownTrue(run, test, site) ? yes() : no(),
      );
      for (const item of at.cases) {
        if (
          !match(
            item.pattern,
            () => true,
            () => false,
          )
        )
          continue;
        if (item.guard && !isKnownTrue(run, yield* resolving(machine, scope, item.guard), item.guard)) continue;
        return yield* block(machine, scope, item.body);
      }
      return;
    }
    case "if":
      return yield* block(
        machine,
        scope,
        isKnownTrue(run, yield* resolving(machine, scope, at.condition), at.condition) ? at.then : at.otherwise,
      );
    case "for":
    case "while": {
      if (at.kind === "for" && at.delegates) {
        yield* resolving(machine, scope, { kind: "yield", isFrom: true, value: at.iterable, position: at.position });
        return;
      }
      const iterable = at.kind === "for" ? yield* resolving(machine, scope, at.iterable) : undefined;
      const async = at.kind === "for" && at.isAsync;
      const iterator = iterable && !async ? iteratorOf(run, iterable, at) : undefined;
      const source = iterable && async ? asyncIterator(run, iterable, at) : undefined;
      const retained = source ?? iterator;
      if (retained) machine.retained.push(retained);
      try {
        for (let i = 0; ; i++) {
          if (!run.live && i > MAX_PASSES) return refuse("too many passes of a suspended loop", at);
          run.live?.proceed(at);
          if (at.kind === "for") {
            const value = source ? yield* asyncNext(machine, source, at) : iterator!.next(at);
            if (!value) break;
            assign(run, scope, at.target, value);
          } else if (!isKnownTrue(run, yield* resolving(machine, scope, at.condition), at.condition)) break;
          const end = yield* block(machine, scope, at.body);
          if (end === "break") return;
          if (typeof end === "object") return end;
        }
      } finally {
        if (retained) machine.retained.pop();
      }
      return yield* block(machine, scope, at.otherwise);
    }
    case "try":
      if (at.handlers[0]?.star) refuse("suspension in a try with except* is not supported", at);
      return yield* guarded(machine, scope, at);
    case "with":
      return yield* managed(machine, scope, at, 0);
    default:
      return refuse("suspension in a " + at.kind + " statement is not supported", at);
  }
}

/** Protect only steps of the body. The caller runs outside the try, even during suspension. */
function* protectedBody(run: Evaluator, steps: Code, at: Node): Code {
  let sent: Value = NONE;
  let error: Raised | undefined;
  for (;;) {
    let point: IteratorYieldResult<{ kind: "await" | "yield"; value: Value }> | undefined;
    const result = contained(
      run,
      () => {
        const step = error ? steps.throw(error) : steps.next(sent);
        if (step.done) return step.value;
        point = step;
        return;
      },
      "a suspended try cannot catch a residual exception",
      at,
    );
    if (result.raised) throw result.raised;
    if (!point) return result.end;
    error = undefined;
    try {
      sent = yield point.value;
    } catch (e) {
      if (!(e instanceof Raised)) throw e;
      error = e;
      sent = NONE;
    }
  }
}

/** Keep the active exception through yields. Only lazy builtin errors still
 * need a context on departure. Python handlers may have edited their own. */
function* handling<T>(run: Evaluator, error: Raised, steps: Steps<T>): Steps<T> {
  run.handled.push(error);
  try {
    return yield* steps;
  } catch (other) {
    if (other instanceof Raised && other !== error) exceptionOf(run, other);
    throw other;
  } finally {
    run.handled.pop();
  }
}

function* guarded(machine: Machine, scope: Scope, at: StatementOf<"try">): Code {
  const { run } = machine;
  function* attempt(): Code {
    let end: Completion;
    try {
      end = yield* protectedBody(run, block(machine, scope, at.body), at);
    } catch (error) {
      if (!(error instanceof Raised)) throw error;
      const instance = exceptionOf(run, error);
      for (const handler of at.handlers) {
        const type = handler.type;
        if (type) {
          const value = yield* handling(run, error, resolving(machine, scope, type));
          if (!whileHandling(run, error, () => catches(run, instance, value, type))) continue;
        }
        tracebackOf(run, error, instance, scope);
        if (handler.name) scope.assign(run.heap, handler.name, instance);
        try {
          return yield* handling(run, error, block(machine, scope, handler.body));
        } finally {
          if (handler.name) scope.remove(run.heap, handler.name);
        }
      }
      throw error;
    }
    return end || (yield* block(machine, scope, at.otherwise));
  }
  let result: Completion;
  try {
    result = yield* attempt();
  } catch (error) {
    if (!(error instanceof Raised)) throw error;
    const end = yield* handling(run, error, block(machine, scope, at.last));
    if (end) return end;
    throw error;
  }
  return (yield* block(machine, scope, at.last)) || result;
}

function* managed(machine: Machine, scope: Scope, at: StatementOf<"with">, index: number): Code {
  const { run } = machine;
  const item = at.items[index];
  if (!item) return yield* block(machine, scope, at.body);
  const obj = yield* resolving(machine, scope, item.context);
  const { enter, exit } = contextMethods(run, obj, item.context, at.isAsync);
  function* call(method: Value, values: Value[]): Steps {
    const result = run.call(method, { values, keywords: new Map() }, at);
    return at.isAsync
      ? yield* awaitValue(run, result, at, machine, method === enter ? "__aenter__" : "__aexit__")
      : result;
  }
  const value = yield* call(enter, []);
  let end: Completion;
  try {
    if (item.target) assign(run, scope, item.target, value);
    machine.retained.push(exit);
    try {
      end = yield* protectedBody(run, managed(machine, scope, at, index + 1), at);
    } finally {
      machine.retained.pop();
    }
  } catch (e) {
    if (!(e instanceof Raised)) throw e;
    const ex = exceptionOf(run, e);
    const args = [ex.type, ex, tracebackOf(run, e, ex, scope)];
    if (isKnownTrue(run, yield* handling(run, e, call(exit, args)), at)) return;
    throw e;
  }
  yield* call(exit, [NONE, NONE, NONE]);
  return end;
}
