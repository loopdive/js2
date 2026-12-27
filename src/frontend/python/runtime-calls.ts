// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The runtime that JavaScript programs use too, as the functions the prelude is written with. */
import type { IrValueId } from "../../ir/core/nodes.js";
import { irIntrinsicFuncRef } from "../../ir/core/callable-bindings.js";
import { IR_ASYNC_CONSOLE_LOG_STRING_FN, IR_ASYNC_NUMBER_TO_STRING_FN } from "../../ir/core/async-callables.js";
import { FMOD_FN } from "../../shared/contracts/number-remainder-helpers.js";
import type { PythonBody, PythonValue } from "./body.js";
import { OBJECT_CALLS } from "./objects/prelude.js";
import { EXTERNREF, F64, STRING } from "./types.js";

/** The shortest text that reads back as the number, as JavaScript writes it. */
export const numberText = (body: PythonBody, number: IrValueId): IrValueId =>
  body.builder.emitCall(irIntrinsicFuncRef(IR_ASYNC_NUMBER_TO_STRING_FN), [number], STRING);

/** The characters of `text` from `start` to `stop`, two `i32`. */
export function partOfText({ builder }: PythonBody, text: IrValueId, start: IrValueId, stop: IrValueId): IrValueId {
  const callee = irIntrinsicFuncRef("js.object.string-substring");
  const part = builder.emitCall(callee, [builder.emitCoerceToExternref(text), start, stop], EXTERNREF);
  return builder.emitFrameHeld(part, STRING);
}

/** Append `text` to the program's output. */
export function writeText(body: PythonBody, text: IrValueId): void {
  body.builder.emitCall(irIntrinsicFuncRef(IR_ASYNC_CONSOLE_LOG_STRING_FN), [text], null);
}

/** Undefined: the call returns None. */
type RuntimeCall = (body: PythonBody, args: readonly IrValueId[]) => PythonValue | undefined;

const unary =
  (type: "int" | "float", operation: "f64.abs" | "f64.floor" | "f64.trunc"): RuntimeCall =>
  (body, [value]) => ({
    type,
    id: body.builder.emitUnary(operation, value!, F64),
  });

const RUNTIME_CALLS: Readonly<Record<string, RuntimeCall>> = {
  ...OBJECT_CALLS,
  _write: (body, [text]) => {
    writeText(body, text!);
    return undefined;
  },
  _number_text: (body, [value]) => ({
    type: "str",
    id: numberText(body, value!),
  }),
  _size: unary("float", "f64.abs"),
  _floor: unary("float", "f64.floor"),
  _whole: unary("int", "f64.trunc"),
  _with_sign: (body, [size, sign]) => ({
    type: "float",
    id: body.builder.emitBinary("f64.copysign", size!, sign!, F64),
  }),
  _remainder: (body, [left, right]) => ({
    type: "float",
    id: body.builder.emitCall(irIntrinsicFuncRef(FMOD_FN), [left!, right!], F64),
  }),
};

/** What the prelude's call of `name` stands for; undefined for any other code and for any other name. */
export function runtimeCall(body: PythonBody, name: string): RuntimeCall | undefined {
  return body.module.isPrelude && Object.hasOwn(RUNTIME_CALLS, name) ? RUNTIME_CALLS[name] : undefined;
}
