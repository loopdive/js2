// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The members of an `IntEnum`, a `StrEnum` or an `Enum` beside `int` or `str`: instances that are numbers or texts too. */
import type { IrValueId } from "../../ir/core/nodes.js";
import type { PythonBody, PythonValue } from "./body.js";
import { isInstance } from "./classes.js";
import { truthConstant } from "./constants.js";
import { type InstanceValue, isNotNone, isPresent, present, readField } from "./instances.js";
import type { Node } from "./syntax.js";
import type { ValueType } from "./types.js";

/** `int` or `str` if the values of `type` are members of such a class. */
export const mixedType = (type: ValueType): "int" | "str" | undefined =>
  isInstance(type) ? type.definition.enumeration?.mixed : undefined;

const isMixed = (value: PythonValue): value is InstanceValue => mixedType(value.type) !== undefined;

const NOWHERE: Node = { position: { line: 0, column: 0 } };

/** The number or the text that `value` is, if it is such a member; else `value`. `fail` raises the error for None. */
export function plain(body: PythonBody, value: PythonValue, fail?: () => void): PythonValue {
  if (!isMixed(value)) return value;
  if (!fail || isPresent(body, value)) return readField(body, value, "value", NOWHERE);
  body.rarely(body.builder.emitRefIsNull(value.id), fail);
  return readField(body, present(body, value), "value", NOWHERE);
}

/**
 * What `ask` says about the number or the text that `value` is, and `otherwise` for None: a value of `type`, by default a
 * truth value and False. Undefined for any other value.
 */
export function askedPlainly(
  body: PythonBody,
  value: PythonValue,
  ask: (inside: PythonValue) => IrValueId,
  type: ValueType = "bool",
  otherwise = (): IrValueId => truthConstant(body, false).id,
): IrValueId | undefined {
  if (!isMixed(value)) return undefined;
  if (isPresent(body, value)) return ask(plain(body, value));
  return body.choose(type, isNotNone(body, value), () => ask(plain(body, present(body, value))), otherwise).id;
}
