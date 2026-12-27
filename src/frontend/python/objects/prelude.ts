// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The part of the prelude (`../prelude.ts`) for programs with objects of CPython, and the functions it is written with. */
import { irIntrinsicFuncRef } from "../../../ir/core/callable-bindings.js";
import type { IrValueId } from "../../../ir/core/nodes.js";
import { RAISED_MARK } from "../../../shared/contracts/native-output.js";
import type { PythonBody, PythonValue } from "../body.js";
import { EXTERNREF, F64, I32, OBJECT, STRING } from "../types.js";
import { i32 } from "./runtime.js";

/**
 * Texts cross as UTF-16 in a buffer of the library. Only what is printed can have characters beyond U+FFFF, which take
 * two places there.
 */
export const OBJECT_PRELUDE = `
def _object_error() -> None:
    name = _failure_name()
    text = _failure_text()
    report = name + ": " + text if text else name
    _write(report + "${RAISED_MARK}" + str(len(report)))
    _throw(report)

def _object_of_text(text: str) -> object:
    size = len(text)
    units = _units(size)
    for place in range(size):
        _put_unit(units, place, _unit_of(text, place))
    return _object_of_units(size)

def _text_of_object(value: object) -> str:
    size = _take_units(value)
    units = _units(0)
    text = _new_text(size)
    for place in range(size):
        _append_unit(text, place, _unit_at(units, place))
    return text

def _str_of_object(value: object) -> str:
    text = _text_of_object(value)
    for place in range(len(text)):
        if 55296 <= _unit_of(text, place) <= 57343:
            raise ValueError("characters beyond U+FFFF are not supported in a value of type str")
    return text

def _str_or(value: object, standard: str) -> str:
    return standard if value is None else _str_of_object(value)

def _int_of_object(value: object) -> int:
    number = _as_int(value)
    if number != number:
        _object_error()
    return _whole(number)

def _float_of_object(value: object) -> float:
    number = _as_float(value)
    if number != number and _has_failed():
        _object_error()
    return number

def _number_of_object(value: object) -> float:
    number = _as_number(value)
    if number == -1.0 and _has_failed():
        _object_error()
    return number

def _bool_of_object(value: object) -> bool:
    return _as_bool(value)
`;

type Call = (body: PythonBody, args: readonly IrValueId[]) => PythonValue | undefined;

const toI32 = ({ builder }: PythonBody, value: IrValueId): IrValueId =>
  builder.emitUnary("i32.trunc_sat_f64_s", value, I32);
const fromI32 = ({ builder }: PythonBody, id: IrValueId): PythonValue => ({
  type: "int",
  id: builder.emitUnary("f64.convert_i32_s", id, F64),
});

const unitAddress = (body: PythonBody, units: IrValueId, place: IrValueId): IrValueId => {
  const { builder } = body;
  const offset = builder.emitBinary("f64.add", place, place, F64);
  return toI32(body, builder.emitBinary("f64.add", units, offset, F64));
};

const failureText =
  (symbol: string): Call =>
  (body) =>
    body.callPrelude("_text_of_object", { type: OBJECT, id: body.objects!.call(body, symbol) });

const number =
  (symbol: string): Call =>
  (body, [value]) => ({ type: "float", id: body.objects!.call(body, symbol, value!) });

export const OBJECT_CALLS: Readonly<Record<string, Call>> = {
  _failure_name: failureText("js2_failure"),
  _failure_text: failureText("js2_failure_text"),
  _throw: ({ builder }, [text]) => {
    builder.emitThrow(builder.emitCoerceToExternref(text!));
    return undefined;
  },
  _units: (body, [size]) => fromI32(body, body.objects!.call(body, "js2_units", toI32(body, size!))),
  _take_units: (body, [value]) => fromI32(body, body.objects!.checked(body, "js2_as_text", value!)),
  _object_of_units: (body, [size]) => body.objects!.object(body, "js2_text", toI32(body, size!)),
  _unit_at: (body, [units, place]) =>
    fromI32(body, body.builder.emitMemoryLoad("uint16", unitAddress(body, units!, place!))),
  _put_unit: (body, [units, place, unit]) => {
    body.builder.emitMemoryStore("uint16", unitAddress(body, units!, place!), toI32(body, unit!));
    return undefined;
  },
  _unit_of: (body, [text, place]) => ({
    type: "int",
    id: body.builder.emitCall(irIntrinsicFuncRef("js.object.string-char-code-at"), [text!, toI32(body, place!)], F64),
  }),
  /** A text that `_append_unit` fills before anyone else sees it. */
  _new_text: ({ builder }, [size]) => {
    const buffer = builder.emitCall(irIntrinsicFuncRef("js.object.string-buffer"), [size!], EXTERNREF);
    return { type: "str", id: builder.emitFrameHeld(buffer, STRING) };
  },
  _append_unit: ({ builder }, [text, place, unit]) => {
    const buffer = builder.emitCoerceToExternref(text!);
    builder.emitCall(irIntrinsicFuncRef("js.object.string-buffer-put"), [buffer, place!, unit!], null);
    return undefined;
  },
  _as_int: number("js2_as_int"),
  _as_float: number("js2_as_float"),
  _as_number: number("PyFloat_AsDouble"),
  _as_bool: (body, [value]) => ({ type: "bool", id: body.objects!.checked(body, "js2_as_bool", value!) }),
  _has_failed: (body) => ({ type: "bool", id: body.objects!.call(body, "js2_has_failed") }),
};
