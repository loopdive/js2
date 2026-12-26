// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Writes C's arithmetic and conversions as IR. */
import type { IrFunctionBuilder } from "../../ir/builder.js";
import type { NumberKind } from "../../ir/core/machine-operators.js";
import type { IrBinop, IrInstr, IrUnop, IrValueId } from "../../ir/core/nodes.js";
import { irVal } from "../../ir/core/types.js";
import { refuse } from "./diagnostics.js";
import type { ArithmeticOperator, ComparisonOperator, Node } from "./syntax.js";
import {
  type ArithmeticType,
  commonType,
  type CType,
  describe,
  INT,
  isArithmetic,
  isScalar,
  isUnsigned,
  kindOf,
  promoted,
  type ScalarType,
  UNSIGNED,
} from "./types.js";

/** A struct is the address where it lies. A call of a `void` function has no `id` that is read. */
export interface CValue<T extends CType = CType> {
  readonly type: T;
  readonly id: IrValueId;
}

export const irTypeOf = (kind: NumberKind) => irVal({ kind });
const I32 = irTypeOf("i32");

const CALCULATIONS: Readonly<Record<ArithmeticOperator, readonly [signed: string, unsigned: string]>> = {
  "+": ["add", "add"],
  "-": ["sub", "sub"],
  "*": ["mul", "mul"],
  "/": ["div_s", "div_u"],
  "%": ["rem_s", "rem_u"],
  "<<": ["shl", "shl"],
  ">>": ["shr_s", "shr_u"],
  "&": ["and", "and"],
  "|": ["or", "or"],
  "^": ["xor", "xor"],
};
/** `i32.and` and its siblings are the operators of truth values in the IR; these are those of bits. */
const BITS_OF_WORDS: Readonly<Record<string, IrBinop>> = {
  shl: "js.shl",
  shr_s: "js.shr_s",
  shr_u: "js.shr_u",
  and: "js.bitand",
  or: "js.bitor",
  xor: "js.bitxor",
};
const COMPARISONS: Readonly<Record<ComparisonOperator, string>> = {
  "==": "eq",
  "!=": "ne",
  "<": "lt",
  "<=": "le",
  ">": "gt",
  ">=": "ge",
};

const isFloat = (kind: NumberKind): boolean => kind === "f32" || kind === "f64";

/** `calculate` is the name without the kind of the operands. */
function operatorOf(calculate: string, kind: NumberKind): IrBinop {
  if (isFloat(kind)) return `${kind}.${calculate.replace(/_[su]$/, "")}` as IrBinop;
  return (kind === "i32" && BITS_OF_WORDS[calculate]) || (`${kind}.${calculate}` as IrBinop);
}

export class Code {
  constructor(readonly builder: IrFunctionBuilder) {}

  /** The instructions that `write` writes, in a list of their own. */
  readonly inside = (write: () => void): IrInstr[] => this.builder.collectBodyInstrs(write);

  number(value: number | bigint, type: ScalarType): CValue<ScalarType> {
    const kind = kindOf(type);
    const constant =
      kind === "i64"
        ? { kind, value: BigInt.asIntN(64, BigInt(value)) }
        : { kind, value: kind === "i32" ? Number(value) | 0 : Number(value) };
    return { type, id: this.builder.emitConst(constant, irTypeOf(kind)) };
  }

  word(value: number): IrValueId {
    return this.number(value, INT).id;
  }

  words(operator: IrBinop, left: IrValueId, right: IrValueId): IrValueId {
    return this.builder.emitBinary(operator, left, right, I32);
  }

  unary(operator: IrUnop, value: IrValueId, result: NumberKind): IrValueId {
    return this.builder.emitUnary(operator, value, irTypeOf(result));
  }

  /** `address` and `count` elements of `size` bytes. */
  moved(address: IrValueId, count: CValue, size: number, operator: "+" | "-", at: Node): IrValueId {
    const elements = this.converted(count, UNSIGNED, at).id;
    const bytes = size === 1 ? elements : this.words("i32.mul", elements, this.word(size));
    return this.words(operator === "+" ? "i32.add" : "i32.sub", address, bytes);
  }

  arithmetic(operator: ArithmeticOperator, left: CValue, right: CValue, at: Node): CValue<ArithmeticType> {
    if (!isArithmetic(left.type) || !isArithmetic(right.type))
      refuse(`${operator} does not work on ${describe(left.type)} and ${describe(right.type)}`, at);
    const type = operator === "<<" || operator === ">>" ? promoted(left.type) : commonType(left.type, right.type);
    const kind = kindOf(type);
    if (isFloat(kind) && !"+-*/".includes(operator)) refuse(`${operator} does not work on ${describe(type)}`, at);
    const [a, b] = [this.converted(left, type, at).id, this.converted(right, type, at).id];
    const name = CALCULATIONS[operator][isUnsigned(type) ? 1 : 0];
    return { type, id: this.builder.emitBinary(operatorOf(name, kind), a, b, irTypeOf(kind)) };
  }

  /** The operands of a comparison of addresses can also be integers, such as the zero of `NULL`. */
  comparison(operator: ComparisonOperator, left: CValue, right: CValue, at: Node): CValue<ScalarType> {
    if (!isScalar(left.type) || !isScalar(right.type))
      refuse(`${operator} does not work on ${describe(left.type)} and ${describe(right.type)}`, at);
    const type = isArithmetic(left.type) && isArithmetic(right.type) ? commonType(left.type, right.type) : UNSIGNED;
    const [a, b] = [this.converted(left, type, at).id, this.converted(right, type, at).id];
    const sign = operator === "==" || operator === "!=" ? "" : isUnsigned(type) ? "_u" : "_s";
    return { type: INT, id: this.words(operatorOf(COMPARISONS[operator] + sign, kindOf(type)), a, b) };
  }

  /** Whether the value is not zero, as an i32 that is zero or one. */
  truth({ type, id }: CValue, at: Node): IrValueId {
    if (!isScalar(type)) refuse(`${describe(type)} is neither true nor false`, at);
    const kind = kindOf(type);
    return this.words(operatorOf("ne", kind), id, this.number(0, type).id);
  }

  converted<T extends CType>(value: CValue, type: T, at: Node): CValue<T> {
    if (value.type === type) return value as CValue<T>;
    const { type: from, id } = value;
    if (type.kind === "void") return { type, id };
    if (from.kind === "struct" && type.kind === "struct" && from.name === type.name) return { type, id };
    if (!isScalar(from) || !isScalar(type)) refuse(`${describe(from)} cannot become ${describe(type)}`, at);
    if (type.kind === "integer" && type.name === "_Bool") return { type, id: this.truth(value, at) };
    const crossesPointer =
      (from.kind === "floating" && type.kind === "pointer") || (from.kind === "pointer" && type.kind === "floating");
    if (crossesPointer) refuse(`${describe(from)} cannot become ${describe(type)}`, at);
    return { type, id: this.convertedNumber(id, from, type) };
  }

  private convertedNumber(id: IrValueId, from: ScalarType, to: ScalarType): IrValueId {
    const [source, target] = [kindOf(from), kindOf(to)];
    const wide = source === target ? id : this.changedKind(id, source, target, isUnsigned(isFloat(source) ? to : from));
    if (to.kind !== "integer" || to.size >= 4) return wide;
    const keeps =
      from.kind === "integer" &&
      from.size <= to.size &&
      (from.signed === to.signed || (from.size < to.size && !from.signed));
    return keeps ? wide : this.narrowed(wide, to.size * 8, to.signed);
  }

  private changedKind(id: IrValueId, from: NumberKind, to: NumberKind, unsigned: boolean): IrValueId {
    const sign = unsigned ? "u" : "s";
    if (from === "i32" && to === "i64") return this.unary(`i64.extend_i32_${sign}`, id, to);
    if (from === "i64" && to === "i32") return this.unary("i32.wrap_i64", id, to);
    if (from === "f64" && to === "f32") return this.unary("f32.demote_f64", id, to);
    if (from === "f32") {
      const wide = this.unary("f64.promote_f32", id, "f64");
      return to === "f64" ? wide : this.changedKind(wide, "f64", to, unsigned);
    }
    if (from === "f64") return this.unary(`${to}.trunc_sat_f64_${sign}` as IrUnop, id, to);
    return this.unary(`${to}.convert_${from}_${sign}` as IrUnop, id, to);
  }

  /** The low `bits` of a word, with the bits above that the narrow type gives it. */
  private narrowed(id: IrValueId, bits: number, signed: boolean): IrValueId {
    if (!signed) return this.words("js.bitand", id, this.word(2 ** bits - 1));
    const unused = this.word(32 - bits);
    return this.words("js.shr_s", this.words("js.shl", id, unused), unused);
  }

  negative({ type: given, id }: CValue, at: Node): CValue {
    if (!isArithmetic(given)) refuse(`- does not work on ${describe(given)}`, at);
    const type = promoted(given);
    if (type.kind === "integer") return this.arithmetic("-", this.number(0, type), { type: given, id }, at);
    const kind = kindOf(type);
    return { type, id: this.unary(kind === "f32" ? "f32.neg" : "f64.neg", id, kind) };
  }
}
