// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Exceptions as values: how a program makes, throws and reports one. */
import type { IrValueId } from "../../ir/core/nodes.js";
import type { PythonBody, PythonValue } from "./body.js";
import type { InstanceType } from "./classes.js";
import { joined, lengthOf, truth } from "./containers.js";
import { refuse } from "./diagnostics.js";
import { EXCEPTIONS, LIMITS } from "./exceptions.js";
import { construct, type InstanceValue, present } from "./instances.js";
import { intConstant } from "./numbers.js";
import { writeText } from "./runtime-calls.js";
import type { Expression, Node } from "./syntax.js";
import { textOf } from "./texts.js";

/**
 * When an exception ends the program, the last thing in its output is the text of what was raised, then this mark and
 * the length of the text.
 */
export const RAISED_MARK = "\0";

/** `ValueError(text)`, before it is an object. */
export interface NewException {
  readonly name: string;
  readonly message: PythonValue;
  /** The message, if it is a constant. */
  readonly constant: string | undefined;
  /** A limit of this frontend, where Python goes on: no program can handle it. */
  readonly isLimit: boolean;
}

/** `name(…)` with the values `args`, the first of which is that of `given`; undefined if `name` is no exception. */
export function newException(
  body: PythonBody,
  name: string,
  args: readonly PythonValue[],
  given: Expression | undefined,
  at: Node,
  isWhole = false,
): NewException | undefined {
  const limited = body.module.isPrelude ? LIMITS.get(name) : undefined;
  if (!limited && !isWhole && !EXCEPTIONS.has(name)) return undefined;
  const [message = { type: "str", id: body.builder.emitStringConst("") }] = args;
  if (args.length > 1) refuse("an exception takes one text", at);
  if (message.type !== "str")
    refuse(`the text of an exception has to be of type str, not ${message.type}`, given ?? at);
  const constant = given ? (given.kind === "str" ? given.value : undefined) : "";
  return { name: limited ?? name, message, constant, isLimit: limited !== undefined };
}

export const exceptionType = ({ prelude }: PythonBody): InstanceType => prelude.class("Exception")!;

export function objectOf(
  body: PythonBody,
  { name, message, constant, isLimit }: NewException,
  at: Node,
): InstanceValue {
  const text = (value: string): PythonValue => ({ type: "str", id: body.builder.emitStringConst(value) });
  // No handler takes an exception without a name.
  const args = isLimit ? [text(""), text(`${name}: ${constant}`)] : [text(name), message];
  return construct(body, exceptionType(body), args, at);
}

/** Leave the code here with `error`, in the way that the program throws. */
export function throwNew(body: PythonBody, error: NewException | InstanceValue, at: Node): void {
  const { builder, module } = body;
  let thrown: PythonValue;
  if (module.canHandle) thrown = "id" in error ? error : objectOf(body, error, at);
  else if (module.raise) {
    const [name, message] =
      "id" in error
        ? ["_get_name", "__str__"].map((method) => asked(body, error, method, at).id)
        : [builder.emitStringConst(error.name), error.message.id];
    module.raise(builder, name!, message!);
    thrown = { type: "str", id: message! };
  } else thrown = "id" in error ? reportedObject(body, error, at) : reportedNew(body, error, at);
  builder.emitThrow(builder.emitCoerceToExternref(thrown.id));
  body.bound = undefined;
}

/** Run the code that `lower` emits, and report an exception that leaves it: the host has called it. */
export function reporting(body: PythonBody, at: Node, lower: () => void): void {
  const { builder } = body;
  const payloadSlot = builder.declareSlot("$raised", { kind: "externref" });
  const code = builder.collectBodyInstrs(lower);
  const report = builder.collectBodyInstrs(() => {
    reportedObject(body, caught(body, payloadSlot), at);
    builder.emitThrow(builder.emitSlotRead(payloadSlot));
  });
  builder.emitTry({ body: code, catchClause: { payloadSlot, body: report } });
}

/** The exception that a `catch` has put into `slot`. All that a program with `try` throws are objects of ours. */
export function caught(body: PythonBody, slot: number): InstanceValue {
  const type = exceptionType(body);
  return present(body, { type, id: body.builder.emitFrameHeld(body.builder.emitSlotRead(slot), type.irType) });
}

/** What the exception's `method` answers, one of those of the prelude. */
export const asked = (body: PythonBody, error: InstanceValue, method: string, at: Node): PythonValue =>
  body.call(error.type.method(method)!, [error], at)!;

/**
 * Write the report of an exception, and answer its text: `ValueError: what is wrong`, as Python's own report ends, without
 * the colon if there is no message.
 */
function reportedNew(body: PythonBody, { name, message, constant }: NewException, at: Node): PythonValue {
  const { builder } = body;
  if (constant !== undefined) {
    const known = constant ? `${name}: ${constant}` : name;
    return reported(body, { type: "str", id: builder.emitStringConst(known) }, intConstant(body, known.length), at);
  }
  const alone = (): IrValueId => builder.emitStringConst(name);
  const full = (): IrValueId => joined(body, [builder.emitStringConst(`${name}: `), message.id]).id;
  const text = body.choose("str", truth(body, message), full, alone);
  return reported(body, text, lengthOf(body, text, at), at);
}

function reportedObject(body: PythonBody, error: InstanceValue, at: Node): PythonValue {
  const text = asked(body, error, "_report", at);
  return reported(body, text, lengthOf(body, text, at), at);
}

function reported(body: PythonBody, text: PythonValue, length: PythonValue, at: Node): PythonValue {
  writeText(body, joined(body, [text.id, body.builder.emitStringConst(RAISED_MARK), textOf(body, length, at)]).id);
  return text;
}
