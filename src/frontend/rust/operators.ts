// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The binary and unary operators of the MIR. */
import type { IrUnop, IrValueId } from "../../ir/core/nodes.js";
import { type FunctionBody, integerOf } from "./function-body.js";
import { calculated, isComparison, isShift, ordering, overflowing } from "./integers.js";
import type { Rvalue, RustType } from "./mir.js";
import { bitsOf, carrierOf, type Integer, isFloat, type Numbers } from "./numbers.js";
import type { Value } from "./places.js";
import { calculatedWide, comparedWide, overflowingWide, type Wide } from "./wide.js";

const FLOAT_OPERATORS: Readonly<Record<string, string>> = { Add: "add", Sub: "sub", Mul: "mul", Div: "div" };
/** The operators that say what they do when the result does not fit, or that it always does. */
const VARIANT = /(?:Unchecked|WithOverflow)$/;

const isWide = ({ pieces, size }: RustType): boolean => pieces?.length === 2 && size === 16;
const isWidePointer = ({ pieces }: RustType): boolean => pieces?.length === 2;

type Binary = Extract<Rvalue, { binary: string }>;

export function binaryValue(fn: FunctionBody, { binary, left, right, stride }: Binary): Value {
  const { numbers } = fn;
  const type = fn.typeOf(left);
  const [a, b] = [fn.value(left), fn.value(right)];
  if (binary === "Offset") return [numbers.add(a[0]!, numbers.scaled(b[0]!, stride!))];
  const operator = binary.replace(VARIANT, "");
  const count = () => shiftCount(numbers, type, fn.typeOf(right), b[0]!);
  if (isWide(type)) {
    const operand = isShift(operator) ? ([count(), count()] as const) : (b as unknown as Wide);
    return wideValue(fn, binary, operator, type, a as unknown as Wide, operand);
  }
  if (isWidePointer(type)) return [comparedPointers(numbers, operator, a, b)];
  const kind = type.pieces![0]![1];
  if (isFloat(kind))
    return [numbers.binary(FLOAT_OPERATORS[operator] ?? operator.toLowerCase(), carrierOf(kind), a[0]!, b[0]!)];
  const integer = integerOf(type)!;
  const compared = (name: string) => calculated(numbers, name, integer, a[0]!, b[0]!);
  if (operator === "Cmp") return [ordering(numbers, compared("Gt"), compared("Lt"))];
  if (binary.endsWith("WithOverflow")) return overflowing(numbers, operator, integer, a[0]!, b[0]!);
  return [isShift(operator) ? calculated(numbers, operator, integer, a[0]!, count()) : compared(operator)];
}

/** Less than the bits of the value; an i64 for one of 128 bits. */
function shiftCount(numbers: Numbers, value: RustType, countType: RustType, count: IrValueId): IrValueId {
  const bits = value.size * 8;
  const to = value.size > 4 ? "i64" : "i32";
  const fitting = numbers.integerAs(count, integerOf(countType)!, to);
  return numbers.binary("and", to, fitting, numbers.constant(to, bits - 1));
}

function wideValue(fn: FunctionBody, name: string, operator: string, type: RustType, a: Wide, b: Wide): Value {
  const { numbers } = fn;
  const signed = type.signed === true;
  const compared = (order: string) => comparedWide(numbers, order, signed, a, b);
  if (isComparison(operator)) return [compared(operator)];
  if (operator === "Cmp") return [ordering(numbers, compared("Gt"), compared("Lt"))];
  const result = name.endsWith("WithOverflow")
    ? overflowingWide(numbers, operator, signed, a, b)
    : calculatedWide(numbers, operator, signed, a, b);
  return result ?? fn.refuse(`${name} with 128 bits`);
}

/** By the address, and then by the metadata. */
function comparedPointers(numbers: Numbers, operator: string, a: Value, b: Value): IrValueId {
  const words = (name: string, piece: 0 | 1) => numbers.binary(name, "i32", a[piece]!, b[piece]!);
  if (operator === "Eq") return numbers.binary("and", "i32", words("eq", 0), words("eq", 1));
  if (operator === "Ne") return numbers.binary("or", "i32", words("ne", 0), words("ne", 1));
  const less = (name: string) =>
    numbers.select(words("eq", 0), words(`${name}_u`, 1), words(`${name.slice(0, 1)}t_u`, 0), "i32");
  return operator === "Cmp" ? ordering(numbers, less("gt"), less("lt")) : less(operator.toLowerCase());
}

type Unary = Extract<Rvalue, { unary: string }>;

export function unaryValue(fn: FunctionBody, { unary, operand }: Unary): Value {
  const type = fn.typeOf(operand);
  const value = fn.value(operand);
  if (unary === "PtrMetadata") return value.slice(1);
  const { numbers } = fn;
  if (isWide(type)) {
    const wide = value as unknown as Wide;
    const [low, high] = unary === "Neg" ? [0, 0] : [-1, -1];
    const constant: Wide = [numbers.constant("i64", low), numbers.constant("i64", high)];
    return calculatedWide(numbers, unary === "Neg" ? "Sub" : "BitXor", false, constant, wide)!;
  }
  const kind = type.pieces![0]![1];
  const [number] = value;
  if (isFloat(kind)) return [numbers.unary(`${kind}.neg` as IrUnop, number!, carrierOf(kind))];
  if (type.name === "bool") return [numbers.not(number!)];
  const integer: Integer = integerOf(type)!;
  if (unary === "Neg") return [calculated(numbers, "Sub", integer, numbers.constant(kind, 0), number!)];
  return [calculated(numbers, "BitXor", integer, number!, numbers.constant(kind, (1n << BigInt(bitsOf(kind))) - 1n))];
}
