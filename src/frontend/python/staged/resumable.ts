// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Resume compound expressions in Python evaluation order. An already evaluated
 * operand is retained across suspension, never reevaluated on send or throw. */
import { refuse } from "../diagnostics.js";
import type { Expression, ExpressionOf, Node } from "../syntax.js";
import { enter } from "./dicts.js";
import { raise, Raised } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { Captured, evaluate } from "./expressions.js";
import { iteratorOf, MAX_PASSES } from "./iteration.js";
import { isKnownTrue } from "./operators.js";
import { Scope } from "./scope.js";
import { awaitValue, delegate } from "./delegation.js";
import { Machine, machineOf, type Steps } from "./suspension.js";
import { assign } from "./targets.js";
import { Cells, DictObject, ListObject, NONE, typeName, type Value } from "./values.js";

const pending = new WeakMap<object, boolean>();
export function suspends(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  const seen = pending.get(node);
  if (seen !== undefined) return seen;
  const { kind, isAsync } = node as { kind?: string; isAsync?: boolean };
  if (kind === "function" || kind === "class" || kind === "lambda") return false;
  const result =
    !!isAsync ||
    kind === "yield" ||
    kind === "await" ||
    Object.values(node).some((child) => {
      if (child?.kind === "comprehension" && child.result === "generator") return suspends(child.clauses[0].iterable);
      return suspends(child);
    });
  pending.set(node, result);
  return result;
}

export function* resolving(machine: Machine, scope: Scope, at: Expression): Steps {
  const { run } = machine;
  if (!suspends(at)) return evaluate(run, scope, at);
  const resolve = (expr: Expression) => resolving(machine, scope, expr);
  const ready = (expr: Expression) => captured(machine, scope, expr);
  switch (at.kind) {
    case "await":
      return yield* awaitValue(run, yield* resolve(at.operand), at, machine);
    case "yield": {
      const value = at.value ? yield* resolve(at.value) : NONE;
      if (at.isFrom) {
        const coroutine = machineOf(value)?.flavor === "coroutine";
        if (coroutine && !machine.fn?.properties.has("iterable_coroutine"))
          return raise("TypeError", "cannot 'yield from' a coroutine object in a non-coroutine generator", at);
        return yield* delegate(
          run,
          coroutine || value.kind === "iterator" ? value : iteratorOf(run, value, at),
          at,
          machine,
          false,
        );
      }
      return yield { kind: "yield", value };
    }
    case "and":
    case "or": {
      const left = yield* resolve(at.left);
      if (isKnownTrue(run, left, at) === (at.kind === "or")) return left;
      return yield* resolve(at.right);
    }
    case "conditional":
      return yield* resolve(isKnownTrue(run, yield* resolve(at.condition), at) ? at.whenTrue : at.whenFalse);
    case "comparison": {
      let left = yield* ready(at.operands[0]!);
      for (const [index, op] of at.operators.entries()) {
        const right = yield* ready(at.operands[index + 1]!);
        const result = evaluate(run, scope, { ...at, operators: [op], operands: [left, right] });
        if (index === at.operators.length - 1 || !isKnownTrue(run, result, at)) return result;
        left = right;
      }
      return refuse("empty comparison", at);
    }
    case "arithmetic":
      return evaluate(run, scope, { ...at, left: yield* ready(at.left), right: yield* ready(at.right) });
    case "not":
    case "invert":
    case "plus":
    case "negate":
      return evaluate(run, scope, { ...at, operand: yield* ready(at.operand) });
    case "named":
      return evaluate(run, scope, { ...at, value: yield* ready(at.value) });
    case "attribute":
      return evaluate(run, scope, { ...at, object: yield* ready(at.object) });
    case "index":
      return evaluate(run, scope, { ...at, object: yield* ready(at.object), index: yield* ready(at.index) });
    case "slice":
      return evaluate(run, scope, {
        ...at,
        start: at.start && (yield* ready(at.start)),
        stop: at.stop && (yield* ready(at.stop)),
        step: at.step && (yield* ready(at.step)),
      });
    case "formatted":
      return evaluate(run, scope, { ...at, value: yield* ready(at.value), spec: yield* ready(at.spec) });
    case "format": {
      const parts: Expression[] = [];
      for (const part of at.parts) parts.push(yield* ready(part));
      return evaluate(run, scope, { ...at, parts });
    }
    case "call": {
      const callee = yield* ready(at.callee);
      const args = yield* operands(machine, scope, at.args);
      const keywords = [];
      for (const kw of at.keywords) keywords.push({ ...kw, value: yield* ready(kw.value) });
      return evaluate(run, scope, { ...at, callee, args, keywords });
    }
    case "list":
    case "set":
    case "tuple":
      return evaluate(run, scope, { ...at, elements: yield* operands(machine, scope, at.elements) });
    case "dict": {
      const entries = [];
      for (const entry of at.entries)
        entries.push({ key: entry.key && (yield* ready(entry.key)), value: yield* ready(entry.value) });
      return evaluate(run, scope, { ...at, entries });
    }
    case "comprehension":
      return yield* comprehension(machine, scope, at);
    default:
      return refuse("suspension in a " + at.kind + " expression is not supported", at);
  }
}

function* captured(machine: Machine, scope: Scope, at: Expression): Steps<Expression> {
  return new Captured(at.position, yield* resolving(machine, scope, at));
}

function* operands(machine: Machine, scope: Scope, items: readonly Expression[]): Steps<Expression[]> {
  const values: Expression[] = [];
  for (const item of items) {
    if (item.kind === "starred") {
      const spread = yield* resolving(machine, scope, item.value);
      for (const value of machine.run.iterate(spread, item)) values.push(new Captured(item.position, value));
    } else values.push(yield* captured(machine, scope, item));
  }
  return values;
}

export function asyncIterator(run: Evaluator, source: Value, at: Node): Value {
  if (machineOf(source)?.flavor === "async_generator") return source;
  const it = run.special(source, "__aiter__", [], at);
  if (!it)
    return raise("TypeError", "'async for' requires an object with __aiter__ method, got " + typeName(source), at);
  if (machineOf(it)?.flavor === "async_generator" || (it.kind === "instance" && it.type.find("__anext__"))) return it;
  return raise(
    "TypeError",
    "'async for' received an object from __aiter__ that does not implement __anext__: " + typeName(it),
    at,
  );
}

export function* asyncNext(machine: Machine, source: Value, at: Node): Steps<Value | undefined> {
  try {
    const next = machine.run.callMethod(source, "__anext__", [], at);
    return yield* awaitValue(machine.run, next, at, machine, "async for");
  } catch (e) {
    if (e instanceof Raised && e.exception === "StopAsyncIteration") return;
    throw e;
  }
}

/** anext returns the original awaitable unless a default has to intercept exhaustion. */
export function anext(run: Evaluator, iterator: Value, otherwise: Value | undefined, at: Node): Value {
  if (
    machineOf(iterator)?.flavor !== "async_generator" &&
    !(iterator.kind === "instance" && iterator.type.find("__anext__"))
  )
    return raise("TypeError", "'" + typeName(iterator) + "' object is not an async iterator", at);
  const next = run.callMethod(iterator, "__anext__", [], at);
  if (!otherwise) return next;
  function* drive(): Steps {
    try {
      return yield* awaitValue(run, next, at, op);
    } catch (error) {
      if (error instanceof Raised && error.exception === "StopAsyncIteration") return otherwise!;
      throw error;
    }
  }
  const op = new Machine(run, "anext_awaitable", drive(), (_, f) => f());
  return op.object();
}

type Comp = ExpressionOf<"comprehension">;
function* comprehension(machine: Machine, outer: Scope, at: Comp): Steps {
  const initial = yield* resolving(machine, outer, at.clauses[0]!.iterable);
  if (at.result === "generator") return asyncExpression(machine.run, outer, at, initial);
  return yield* collect(machine, outer, at, initial);
}

export function asyncExpression(run: Evaluator, outer: Scope, at: Comp, initial: Value): Value {
  const source = at.clauses[0]!.isAsync ? asyncIterator(run, initial, at) : iteratorOf(run, initial, at);
  function* start(): Steps {
    return yield* collect(machine, outer, at, source);
  }
  const machine = new Machine(run, "async_generator", start(), (_, f) => f());
  return machine.object();
}

function* collect(machine: Machine, outer: Scope, at: Comp, initial: Value): Steps {
  const { run } = machine;
  const scope = new Scope(new Cells(), outer.inside, outer.module);
  const values: Value[] = [];
  const mapping = new DictObject(at.key ? "dict" : "set");
  function* visit(index: number): Steps<void> {
    const clause = at.clauses[index];
    if (!clause) {
      const key = at.key ? yield* resolving(machine, scope, at.key) : undefined;
      const item = yield* resolving(machine, scope, at.element);
      if (at.result === "generator") yield { kind: "yield", value: item };
      else if (at.result === "list") values.push(item);
      else enter(mapping, key ?? item, key ? item : NONE, at, run);
      return;
    }
    const source = index === 0 ? initial : yield* resolving(machine, scope, clause.iterable);
    const prebuilt = index === 0 && at.result === "generator";
    const it = clause.isAsync ? (prebuilt ? source : asyncIterator(run, source, at)) : undefined;
    const sync = it ? undefined : iteratorOf(run, source, at);
    loop: for (let pass = 0; ; pass++) {
      if (!run.live && pass > MAX_PASSES) refuse("too many passes of a suspended comprehension", at);
      run.live?.proceed(at);
      const value = it ? yield* asyncNext(machine, it, at) : sync!.next(at);
      if (!value) return;
      assign(run, scope, clause.target, value);
      for (const check of clause.conditions)
        if (!isKnownTrue(run, yield* resolving(machine, scope, check), check)) continue loop;
      yield* visit(index + 1);
    }
  }
  yield* visit(0);
  return at.result === "list" ? new ListObject(values) : at.result === "generator" ? NONE : mapping;
}
