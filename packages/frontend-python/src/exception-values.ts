// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Exceptions as values: how a program makes, throws and reports one. */
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import { RAISED_MARK } from "@loopdive/js2-core/shared/contracts/native-output.js";
import type { PythonBody, PythonValue } from "./body.js";
import type { InstanceType } from "./classes.js";
import { refuseKeywords } from "./arguments.js";
import { textConstant } from "./constants.js";
import { joined, lengthOf, truth } from "./containers.js";
import { reprOf } from "./texts.js";
import { refuse } from "./diagnostics.js";
import { LIMITS, RAISED } from "./exceptions.js";
import { construct, type InstanceValue, present } from "./instances.js";
import { isOwnCode } from "./library.js";
import { intConstant } from "./numbers.js";
import { writeText } from "./runtime-calls.js";
import type { Expression, Node } from "./syntax.js";
import { textOf } from "./texts.js";

/** `ValueError(text)`, before it is an object. */
export interface NewException {
  readonly name: string;
  readonly message: PythonValue;
  /** The message, if it is a constant. */
  readonly constant: string | undefined;
  /** A limit of this frontend, where Python goes on: no program can handle it. */
  readonly isLimit: boolean;
}

/**
 * The exception that `at` makes, a call of `name` or, where it is raised, the name alone (`isWhole`: Python itself names it).
 * Undefined if `name` is no exception.
 */
export function newException(
  body: PythonBody,
  name: string,
  at: Expression,
  lower: (expression: Expression) => PythonValue,
  isWhole = false,
): NewException | undefined {
  const { module } = body;
  const { exceptionTypes } = module;
  const limited = module.isPrelude ? LIMITS.get(name) : undefined;
  const given = module.exception(name);
  // One of a class that Python makes with more than a text is only for our own code.
  const own = given && (isOwnCode(module.name) || exceptionTypes.isOwn(given)) ? given : undefined;
  if (own) body.useOfModule(name, at);
  if (!limited && !own && !isWhole && !RAISED.includes(name)) return undefined;
  const fullName = limited ?? own ?? name;
  if (name === "StopIteration" && !module.canHandle)
    refuse("StopIteration in a file that imports from another one is not supported", at);
  const isCall = at.kind === "call";
  if (isCall) refuseKeywords(at);
  const [text, more] = isCall ? at.args : [];
  if (more) refuse("an exception takes one text", at);
  // Its text is that of the key as Python code.
  const isKey = !isWhole && text !== undefined && exceptionTypes.family("KeyError").includes(fullName);
  const about = text ? lower(text) : textConstant(body, "");
  // Any other object, whose text it is, is only supported in a program that can have objects.
  const whole: PythonValue =
    isKey || !body.objects || about.type === "str" ? about : { type: "str", id: textOf(body, about, at) };
  const message: PythonValue = isKey ? { type: "str", id: reprOf(body, whole, at) } : whole;
  if (message.type !== "str") refuse(`the text of an exception has to be of type str, not ${message.type}`, text!);
  const constant = isKey ? undefined : text ? (text.kind === "str" ? text.value : undefined) : "";
  return { name: fullName, message, constant, isLimit: limited !== undefined };
}

export const exceptionType = ({ prelude }: PythonBody): InstanceType => prelude.class("Exception")!;

export const objectOf = (body: PythonBody, { name, message }: NewException, at: Node): InstanceValue =>
  construct(body, exceptionType(body), [textConstant(body, name), message], at);

/** Leave the code here with `error`, in the way that the program throws. */
export function throwNew(body: PythonBody, error: NewException | InstanceValue, at: Node): void {
  const { builder, module } = body;
  body.bound = undefined;
  let thrown: PythonValue;
  if (module.canHandle) {
    if ("isLimit" in error && error.isLimit) {
      // The function ends here with a trap, which no `try` and no `finally` takes.
      reportedNew(body, error, at);
      return;
    }
    thrown = "id" in error ? error : objectOf(body, error, at);
  } else if (module.raise) {
    if ("id" in error) thrown = raisedOutside(body, error, at);
    else {
      thrown = error.message;
      module.raise(builder, builder.emitStringConst(error.name), thrown.id);
    }
  } else thrown = "id" in error ? reportedObject(body, error, at) : reportedNew(body, error, at);
  builder.emitThrow(builder.emitCoerceToExternref(thrown.id));
}

/** Throw `error` as an exception of the language around the program, and answer its text. */
function raisedOutside(body: PythonBody, error: InstanceValue, at: Node): PythonValue {
  const [name, text] = ["_get_name", "__str__"].map((method) => asked(body, error, method, at));
  body.module.raise!(body.builder, name!.id, text!.id);
  return text!;
}

/** Run the code that `lower` emits, and report an exception that leaves it: the host has called it. */
export function reporting(body: PythonBody, at: Node, lower: () => void): void {
  const { builder } = body;
  const payloadSlot = builder.declareSlot("$raised", { kind: "externref" });
  const code = builder.collectBodyInstrs(lower);
  const report = builder.collectBodyInstrs(() => {
    const error = caught(body, payloadSlot);
    if (body.module.raise) raisedOutside(body, error, at);
    else reportedObject(body, error, at);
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
    return reported(body, textConstant(body, known), intConstant(body, known.length), at);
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
