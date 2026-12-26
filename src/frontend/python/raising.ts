// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `raise`. */
import type { PythonBody } from "./body.js";
import { refuse } from "./diagnostics.js";
import { exceptionType, type NewException, newException, throwNew } from "./exception-values.js";
import { type InstanceValue, isInstanceValue, isPresent, present } from "./instances.js";
import { isOwnName, lowerExpression } from "./lower-expression.js";
import type { Expression, StatementOf } from "./syntax.js";

/**
 * In a program without `try`, an exception is reported where it is raised. Else it is thrown as an object, and `reporting`
 * reports it.
 */
export function raise(body: PythonBody, { error, cause, isWhole, position }: StatementOf<"raise">): void {
  if (!error) {
    const slot = body.handled.at(-1);
    if (slot === undefined)
      refuse("'raise' without an exception is only supported inside of an 'except'", { position });
    throwAgain(body, slot!);
    return;
  }
  const made = madeBy(body, error, isWhole);
  const object = made ? undefined : exceptionOf(body, error);
  // A cause can be None.
  if (cause && cause.kind !== "none" && !madeBy(body, cause)) exceptionOf(body, cause);
  throwNew(body, made ?? checked(body, object!), error);
}

/** Raise the exception in the slot of a handler. */
export function throwAgain(body: PythonBody, slot: number): void {
  body.builder.emitThrow(body.builder.emitSlotRead(slot));
  body.bound = undefined;
}

/** The exception that `error` makes, where it calls or names a built-in one. */
function madeBy(body: PythonBody, error: Expression, isWhole = false): NewException | undefined {
  const callee = error.kind === "call" ? error.callee : error;
  if (callee.kind !== "name" || isOwnName(body, callee.name)) return undefined;
  return newException(body, callee.name, error, (given) => lowerExpression(body, given), isWhole);
}

/** `error`, which Python cannot raise if it is None. */
function checked(body: PythonBody, error: InstanceValue): InstanceValue {
  if (!isPresent(body, error))
    body.rarely(body.builder.emitRefIsNull(error.id), () => body.runPrelude("_no_exception"));
  return present(body, error);
}

/** The value of `error`, which has to be an exception that the program holds. */
function exceptionOf(body: PythonBody, error: Expression): InstanceValue {
  const isMissing = error.kind === "call" && error.callee.kind === "name" && !isOwnName(body, error.callee.name);
  const value = isMissing || error.kind === "none" ? undefined : lowerExpression(body, error);
  return value && isInstanceValue(value) && value.type === exceptionType(body)
    ? value
    : refuse("only a built-in exception can be raised", error);
}
