// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Drive the protocol shared by await and yield from, including foreign iterators. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { attributeIfAny } from "./attributes.js";
import { Raised, raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { exceptionOf } from "./exceptions.js";
import { MAX_PASSES } from "./iteration.js";
import { chained, machineOf, type Machine, type Steps } from "./suspension.js";
import { NONE, typeName, type Value } from "./values.js";

export function* awaitValue(run: Evaluator, value: Value, at: Node, owner: Machine, context?: string): Steps {
  const direct = machineOf(value);
  const native =
    direct &&
    direct.flavor !== "async_generator" &&
    (direct.flavor !== "generator" || direct.fn?.properties.has("iterable_coroutine")) &&
    typeName(value) !== "coroutine_wrapper";
  let iterator: Value | undefined;
  try {
    iterator = native ? value : run.special(value, "__await__", [], at);
  } catch (error) {
    if (context !== "async for" || !(error instanceof Raised)) throw error;
    throw chained(
      run,
      new Raised("TypeError", "'async for' received an invalid object from __anext__: " + typeName(value), at),
      error,
      true,
    );
  }
  if (!iterator) {
    const type = typeName(value);
    if (context?.startsWith("__a"))
      return raise(
        "TypeError",
        "'async with' received an object from " + context + " that does not implement __await__: " + type,
        at,
      );
    return raise(
      "TypeError",
      context
        ? "'" + context + "' received an invalid object from __anext__: " + type
        : "'" + type + "' object can't be awaited",
      at,
    );
  }
  if (!native && iterator.kind === "instance" && machineOf(iterator)?.flavor === "coroutine")
    return raise("TypeError", "__await__() returned a coroutine", at);
  if (!native && iterator.kind !== "iterator" && !(iterator.kind === "instance" && iterator.type.find("__next__")))
    return raise("TypeError", "__await__() returned non-iterator of type '" + typeName(iterator) + "'", at);
  return yield* delegate(run, iterator, at, owner, true);
}

/** Forward send, throw and close. Only the delegate's StopIteration ends the await. */
export function* delegate(run: Evaluator, iterator: Value, at: Node, owner: Machine, waiting: boolean): Steps {
  const sub = machineOf(iterator);
  if (waiting && sub?.flavor === "coroutine" && sub.delegate)
    return raise("RuntimeError", "coroutine is being awaited already", at);
  let sent: Value = NONE;
  let error: Raised | undefined;
  let count = 0;
  for (;;) {
    if (!run.live && ++count > MAX_PASSES) refuse("too many suspended steps", at);
    let item: Value;
    try {
      if (error?.exception === "GeneratorExit") {
        if (sub) sub.close(at);
        else if (attributeIfAny(run, iterator, "close", at)) run.callMethod(iterator, "close", [], at);
        throw error;
      }
      if (sub) {
        const result = sub.advance(at, sent, error);
        if (result.done) return result.value;
        item = result.value.value;
      } else if (error) {
        if (!attributeIfAny(run, iterator, "throw", at)) throw error;
        item = run.callMethod(iterator, "throw", [exceptionOf(run, error)], at);
      } else if (sent.kind !== "none") item = run.callMethod(iterator, "send", [sent], at);
      else if (iterator.kind === "iterator") {
        const next = iterator.next(at);
        if (!next) return NONE;
        item = next;
      } else item = run.callMethod(iterator, "__next__", [], at);
    } catch (e) {
      if (!(e instanceof Raised) || e.exception !== "StopIteration") throw e;
      const args = e.value?.cells.get("args");
      return (args?.kind === "tuple" ? args.items[0] : e.args?.[0]) ?? NONE;
    }
    owner.delegate = iterator;
    error = undefined;
    try {
      sent = yield { kind: waiting ? "await" : "yield", value: item };
    } catch (e) {
      if (!(e instanceof Raised)) throw e;
      error = e;
      sent = NONE;
    } finally {
      owner.delegate = undefined;
    }
  }
}
