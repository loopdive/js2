// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The runtime that JavaScript programs use too, as the functions the prelude is written with. */
import type { IrValueId } from "../../ir/core/nodes.js";
import { irIntrinsicFuncRef } from "../../ir/core/callable-bindings.js";
import { IR_ASYNC_CONSOLE_LOG_STRING_FN, IR_ASYNC_NUMBER_TO_STRING_FN } from "../../ir/core/async-callables.js";
import { HOST_RANDOM } from "../../shared/contracts/host-random.js";
import { FMOD_FN } from "../../shared/contracts/number-remainder-helpers.js";
import type { PythonBody, PythonValue } from "./body.js";
import { BORDERS } from "./characters.js";
import { isOwnCode } from "./library.js";
import { OBJECT_CALLS } from "./objects/prelude.js";
import { refuse } from "./diagnostics.js";
import type { Node } from "./syntax.js";
import { EXTERNREF, F64, I32, I64, irTypeOf, STRING } from "./types.js";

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

const codeAt = ({ builder }: PythonBody, text: IrValueId, at: IrValueId): PythonValue => ({
  type: "int",
  id: builder.emitCall(irIntrinsicFuncRef("js.object.string-char-code-at"), [text, at], F64)!,
});

type RuntimeCall = (body: PythonBody, args: readonly IrValueId[]) => PythonValue;

const unary =
  (type: "int" | "float", operation: "f64.abs" | "f64.floor" | "f64.trunc"): RuntimeCall =>
  (body, [value]) => ({
    type,
    id: body.builder.emitUnary(operation, value!, F64),
  });

const ofMath =
  (name: "acos" | "exp" | "log" | "log2" | "pow"): RuntimeCall =>
  ({ builder }, args) => ({ type: "float", id: builder.emitIntrinsic(`math.${name}`, args)! });

const searched =
  (callee: "js.object.string-index-of" | "js.object.string-last-index-of"): RuntimeCall =>
  ({ builder }, [text, part, start]) => {
    const operands = [text!, part!].map((id) => builder.emitCoerceToExternref(id));
    const from = builder.emitUnary("i32.trunc_sat_f64_s", start!, I32);
    const place = builder.emitCall(irIntrinsicFuncRef(callee), [...operands, from], I32)!;
    return { type: "int", id: builder.emitUnary("f64.convert_i32_s", place, F64) };
  };

const borders =
  (property: keyof typeof BORDERS): RuntimeCall =>
  ({ builder }) => ({ type: "str", id: builder.emitStringConst(BORDERS[property]) });

const changed =
  (callee: "js.object.string-to-lower" | "js.object.string-to-upper"): RuntimeCall =>
  ({ builder }, [text]) => {
    const result = builder.emitCall(irIntrinsicFuncRef(callee), [builder.emitCoerceToExternref(text!)], EXTERNREF)!;
    return { type: "str", id: builder.emitFrameHeld(result, STRING) };
  };

const RUNTIME_CALLS: Readonly<Record<string, RuntimeCall>> = {
  _number_text: (body, [value]) => ({
    type: "str",
    id: numberText(body, value!),
  }),
  _code: (body, [char]) => codeAt(body, char!, body.builder.emitConst({ kind: "i32", value: 0 }, I32)),
  _code_at: (body, [text, place]) => codeAt(body, text!, body.builder.emitUnary("i32.trunc_sat_f64_s", place!, I32)),
  _char_of: ({ builder }, [code]) => {
    const number = (value: number): IrValueId => builder.emitConst({ kind: "f64", value }, F64);
    const buffer = builder.emitCall(irIntrinsicFuncRef("js.object.string-buffer"), [number(1)], EXTERNREF)!;
    builder.emitCall(irIntrinsicFuncRef("js.object.string-buffer-put"), [buffer, number(0), code!], null);
    return { type: "str", id: builder.emitFrameHeld(buffer, STRING) };
  },
  _number_of: ({ builder }, [text]) => {
    const callee = irIntrinsicFuncRef("js.object.parse-float");
    return { type: "float", id: builder.emitCall(callee, [builder.emitCoerceToExternref(text!)], F64)! };
  },
  // The first place of `part` from `start` on, which is within the text; -1 without one.
  _index_of: searched("js.object.string-index-of"),
  // The same for the last place up to `start`.
  _last_index_of: searched("js.object.string-last-index-of"),
  _repeat: ({ builder }, [text, count]) => {
    const operands = [builder.emitCoerceToExternref(text!), builder.emitUnary("i32.trunc_sat_f64_s", count!, I32)];
    const result = builder.emitCall(irIntrinsicFuncRef("js.object.string-repeat"), operands, EXTERNREF)!;
    return { type: "str", id: builder.emitFrameHeld(result, STRING) };
  },
  _starts_with: ({ builder }, [text, part, place]) => {
    const operands = [text!, part!].map((id) => builder.emitCoerceToExternref(id));
    const at = builder.emitUnary("i32.trunc_sat_f64_s", place!, I32);
    return {
      type: "bool",
      id: builder.emitCall(irIntrinsicFuncRef("js.object.string-starts-with"), [...operands, at], irTypeOf("bool"))!,
    };
  },
  // An `int` with the 32 bits of a hash, with a sign.
  _word: ({ builder }, [number]) => {
    const half = builder.emitConst({ kind: "f64", value: 2 ** 31 }, F64);
    return { type: "int", id: builder.emitBinary("f64.sub", builder.emitUnary("f64.floor", number!, F64), half, F64) };
  },
  _mix: ({ builder }, [hash, more]) => {
    const [left, right] = [hash!, more!].map((id) => builder.emitUnary("i32.trunc_sat_f64_s", id, I32));
    const prime = builder.emitConst({ kind: "i32", value: 16777619 }, I32);
    const mixed = builder.emitBinary("i32.mul", builder.emitBinary("js.bitxor", left!, right!, I32), prime, I32);
    return { type: "int", id: builder.emitUnary("f64.convert_i32_s", mixed, F64) };
  },
  // The low bits, which choose the place in a table, get to depend on the high ones.
  _spread: ({ builder }, [hash]) => {
    const bits = builder.emitUnary("i32.trunc_sat_f64_s", hash!, I32);
    const high = builder.emitBinary("js.shr_u", bits, builder.emitConst({ kind: "i32", value: 15 }, I32), I32);
    return {
      type: "int",
      id: builder.emitUnary("f64.convert_i32_s", builder.emitBinary("js.bitxor", bits, high, I32), F64),
    };
  },
  // The low bits of a number in a table of `size` slots, a power of two.
  _slot: ({ builder }, [number, size]) => {
    const [bits, count] = [number!, size!].map((id) =>
      builder.emitUnary("i32.wrap_i64", builder.emitUnary("i64.trunc_f64_s", id, I64), I32),
    );
    const mask = builder.emitBinary("i32.sub", count!, builder.emitConst({ kind: "i32", value: 1 }, I32), I32);
    const slot = builder.emitBinary("js.bitand", bits!, mask, I32);
    return { type: "int", id: builder.emitUnary("f64.convert_i32_s", slot, F64), range: { min: 0, max: 2 ** 31 - 1 } };
  },
  _part_of: (body, [text, ...places]) => {
    const [start, stop] = places.map((place) => body.builder.emitUnary("i32.trunc_sat_f64_s", place, I32));
    return { type: "str", id: partOfText(body, text!, start!, stop!) };
  },
  _printable: borders("printable"),
  _alpha: borders("alpha"),
  _decimal: borders("decimal"),
  _digit: borders("digit"),
  _numeric: borders("numeric"),
  _lower_alone: borders("lower"),
  _upper_alone: borders("upper"),
  _lower: changed("js.object.string-to-lower"),
  _upper: changed("js.object.string-to-upper"),
  _size: unary("float", "f64.abs"),
  _log: ofMath("log"),
  _log2: ofMath("log2"),
  _exp: ofMath("exp"),
  _acos: ofMath("acos"),
  _pow: ofMath("pow"),
  _floor: unary("float", "f64.floor"),
  _whole: unary("int", "f64.trunc"),
  // 32 random bits of the host, or nan if it has none.
  _random_bits: ({ builder }) => ({ type: "float", id: builder.emitCall(irIntrinsicFuncRef(HOST_RANDOM), [], F64)! }),
  _with_sign: (body, [size, sign]) => ({
    type: "float",
    id: body.builder.emitBinary("f64.copysign", size!, sign!, F64),
  }),
  _remainder: (body, [left, right]) => ({
    type: "float",
    id: body.builder.emitCall(irIntrinsicFuncRef(FMOD_FN), [left!, right!], F64),
  }),
};

/** How many texts a call takes, in front of its numbers. */
const TEXTS: Readonly<Record<string, number>> = {
  _code: 1,
  _code_at: 1,
  _number_of: 1,
  _index_of: 2,
  _last_index_of: 2,
  _repeat: 1,
  _starts_with: 2,
  _part_of: 1,
  _lower: 1,
  _upper: 1,
};

/** What the call `at` of `name` in the frontend's own Python stands for; undefined for any other code and any other name. */
export function runtimeCall(
  body: PythonBody,
  name: string,
  args: readonly PythonValue[],
  at: Node,
): PythonValue | undefined {
  const ids = args.map(({ id }) => id);
  if (body.module.isPrelude && Object.hasOwn(OBJECT_CALLS, name)) return OBJECT_CALLS[name]!(body, ids);
  if (!(body.module.isPrelude || isOwnCode(body.module.name)) || !Object.hasOwn(RUNTIME_CALLS, name)) return undefined;
  args.forEach(({ type }, index) => {
    const isWanted = index < (TEXTS[name] ?? 0) ? type === "str" : type === "int" || type === "float";
    if (!isWanted) refuse(`${name}() with a value of type ${type} is not supported`, at);
  });
  return RUNTIME_CALLS[name]!(body, ids);
}
