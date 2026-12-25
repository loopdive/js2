// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The arithmetic of LLVM on one number: narrow integers are zero-extended, and each operator says how it reads them. */
import type { IrUnop, IrValueId } from "../../ir/core/nodes.js";
import { isFloat } from "../machine-code.js";
import { calculated } from "../rust/integers.js";
import { carrierOf, type Integer, type Numbers } from "../rust/numbers.js";
import { type Leaf, UnsupportedLlvmError } from "./layout.js";

const INTEGER: Readonly<Record<string, readonly [name: string, signed: boolean]>> = {
  add: ["Add", false],
  sub: ["Sub", false],
  mul: ["Mul", false],
  udiv: ["Div", false],
  sdiv: ["Div", true],
  urem: ["Rem", false],
  srem: ["Rem", true],
  shl: ["Shl", false],
  lshr: ["Shr", false],
  ashr: ["Shr", true],
  and: ["BitAnd", false],
  or: ["BitOr", false],
  xor: ["BitXor", false],
};
const FLOATING: Readonly<Record<string, string>> = { fadd: "add", fsub: "sub", fmul: "mul", fdiv: "div" };
const ORDERS: Readonly<Record<string, string>> = { eq: "Eq", ne: "Ne", lt: "Lt", le: "Le", gt: "Gt", ge: "Ge" };
const OPPOSITE: Readonly<Record<string, string>> = { eq: "ne", gt: "le", ge: "lt", lt: "ge", le: "gt" };

const signedKind = ({ kind }: Leaf): Integer => {
  if (kind === "u8" || kind === "u16") return { kind: kind === "u8" ? "i8" : "i16", signed: true };
  return { kind, signed: true };
};
const unsigned = ({ kind }: Leaf): Integer => ({ kind, signed: false });

/** A number as one with a sign. */
export function withSign(numbers: Numbers, leaf: Leaf, value: IrValueId): IrValueId {
  if (leaf.bits === 1) return numbers.binary("sub", "i32", numbers.word(0), value);
  return numbers.integerAs(value, unsigned(leaf), signedKind(leaf).kind);
}

export function calculatedNumber(
  numbers: Numbers,
  operator: string,
  leaf: Leaf,
  left: IrValueId,
  right: IrValueId,
): IrValueId {
  if (isFloat(leaf.kind)) {
    const name = FLOATING[operator];
    if (!name) throw new UnsupportedLlvmError(operator);
    return numbers.binary(name, carrierOf(leaf.kind), left, right);
  }
  const [name, signed] = INTEGER[operator]!;
  if (leaf.bits === 1) {
    if (!name.startsWith("Bit")) throw new UnsupportedLlvmError(`${operator} on truth values`);
    return numbers.binary(name.slice(3).toLowerCase(), "i32", left, right);
  }
  if (!signed) return calculated(numbers, name, unsigned(leaf), left, right);
  const type = signedKind(leaf);
  const result = calculated(numbers, name, type, withSign(numbers, leaf, left), withSign(numbers, leaf, right));
  return numbers.integerAs(result, type, leaf.kind);
}

export function comparedNumbers(
  numbers: Numbers,
  predicate: string,
  leaf: Leaf,
  left: IrValueId,
  right: IrValueId,
): IrValueId {
  if (isFloat(leaf.kind)) return comparedFloats(numbers, predicate, carrierOf(leaf.kind) as "f32" | "f64", left, right);
  const signed = predicate.startsWith("s");
  const name = ORDERS[predicate.replace(/^[us]/, "")]!;
  if (!signed) return calculated(numbers, name, unsigned(leaf), left, right);
  return calculated(numbers, name, signedKind(leaf), withSign(numbers, leaf, left), withSign(numbers, leaf, right));
}

/** An `o` before the order: false with a NaN. An `u`: true with one. */
function comparedFloats(
  numbers: Numbers,
  predicate: string,
  kind: "f32" | "f64",
  left: IrValueId,
  right: IrValueId,
): IrValueId {
  const compare = (name: string, a = left, b = right) => numbers.binary(name, kind, a, b);
  const both = (name: "and" | "or", a: IrValueId, b: IrValueId) => numbers.binary(name, "i32", a, b);
  switch (predicate) {
    case "ord":
      return both("and", compare("eq", left, left), compare("eq", right, right));
    case "uno":
      return both("or", compare("ne", left, left), compare("ne", right, right));
    case "one":
      return both("or", compare("lt"), compare("gt"));
    case "ueq":
      return numbers.not(both("or", compare("lt"), compare("gt")));
    case "une":
      return compare("ne");
  }
  const order = predicate.slice(1);
  return predicate.startsWith("o") ? compare(order) : numbers.not(compare(OPPOSITE[order]!));
}

export function castNumber(numbers: Numbers, operator: string, from: Leaf, to: Leaf, value: IrValueId): IrValueId {
  switch (operator) {
    case "trunc": {
      const low = numbers.integerAs(value, unsigned(from), to.kind);
      return to.bits === 1 ? numbers.binary("and", "i32", low, numbers.word(1)) : low;
    }
    case "zext":
      return numbers.integerAs(value, unsigned(from), to.kind);
    case "sext":
      return from.bits === 1
        ? numbers.integerAs(withSign(numbers, from, value), { kind: "i32", signed: true }, to.kind)
        : numbers.integerAs(withSign(numbers, from, value), signedKind(from), to.kind);
    case "fpext":
    case "fptrunc":
      return numbers.changedKind(value, carrierOf(from.kind), carrierOf(to.kind), false);
    case "sitofp":
      return numbers.integerAsFloat(withSign(numbers, from, value), signedKind(from), to.kind as "f32" | "f64");
    case "uitofp":
      return numbers.integerAsFloat(value, unsigned(from), to.kind as "f32" | "f64");
    case "fptosi": {
      const type = signedKind(to);
      return numbers.integerAs(numbers.floatAsInteger(value, from.kind as "f32" | "f64", type), type, to.kind);
    }
    case "fptoui":
      return numbers.floatAsInteger(value, from.kind as "f32" | "f64", unsigned(to));
    case "ptrtoint":
    case "inttoptr":
      return numbers.integerAs(value, unsigned(from), to.kind);
    default:
      return numbers.sameBits(value, from.kind, to.kind);
  }
}

export const negated = (numbers: Numbers, { kind }: Leaf, value: IrValueId): IrValueId =>
  numbers.unary(`${kind}.neg` as IrUnop, value, carrierOf(kind));
