// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The members of an `IntEnum`, a `StrEnum` or an `Enum` beside `int` or `str`: instances that are numbers or texts too. */
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import type { PythonBody, PythonValue } from "./body.js";
import { isInstance } from "./classes.js";
import { textConstant } from "./constants.js";
import { type InstanceValue, isPresent, mappedInstance, present, readField } from "./instances.js";
import { boxed, nothing } from "./optionals.js";
import type { Node } from "./syntax.js";
import type { ValueType } from "./types.js";

/** `int` or `str` if the values of `type` are members of such a class. */
export const mixedType = (type: ValueType): "int" | "str" | undefined =>
  isInstance(type) ? type.definition.enumeration?.mixed : undefined;

export const isMixed = (value: PythonValue): value is InstanceValue => mixedType(value.type) !== undefined;

const NOWHERE: Node = { position: { line: 0, column: 0 } };
const insideOf = (body: PythonBody, member: InstanceValue): PythonValue =>
  readField(body, present(body, member), "value", NOWHERE);

/** The number or the text that `value` is, if it is such a member; else `value`. `fail` raises the error for None. */
export function plain(body: PythonBody, value: PythonValue, fail?: () => void): PythonValue {
  if (!isMixed(value)) return value;
  const raise = fail ?? (() => body.runPrelude("_none_not_expected", textConstant(body, mixedType(value.type)!)));
  if (!isPresent(body, value)) body.rarely(body.builder.emitRefIsNull(value.id), raise);
  return insideOf(body, value);
}

/** The same where None is a value like any other: an optional number or text for a member that can be None. */
export function plainOrNone(body: PythonBody, value: PythonValue): PythonValue {
  if (!isMixed(value)) return value;
  if (isPresent(body, value)) return insideOf(body, value);
  const type = body.module.optionalOf(value.type.field("value")!);
  const some = (member: InstanceValue): IrValueId => boxed(body, type, insideOf(body, member)).id;
  return mappedInstance(body, value, type, some, () => nothing(body, type).id);
}
