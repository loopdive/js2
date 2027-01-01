// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Writes C's arithmetic and conversions as IR. */
import type { IrBinop, IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import { I32, irTypeOf, isFloat, MachineCode } from "@loopdive/js2-core/frontend/machine-code.js";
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

const CALCULATIONS: Readonly<Record<ArithmeticOperator, string>> = {
  "+": "add",
  "-": "sub",
  "*": "mul",
  "/": "div",
  "%": "rem",
  "<<": "shl",
  ">>": "shr",
  "&": "and",
  "|": "or",
  "^": "xor",
};
const COMPARISONS: Readonly<Record<ComparisonOperator, string>> = {
  "==": "eq",
  "!=": "ne",
  "<": "lt",
  "<=": "le",
  ">": "gt",
  ">=": "ge",
};

export class Code extends MachineCode {
  number(value: number | bigint, type: ScalarType): CValue<ScalarType> {
    const kind = kindOf(type);
    const constant =
      kind === "i64"
        ? { kind, value: BigInt.asIntN(64, BigInt(value)) }
        : { kind, value: kind === "i32" ? Number(value) | 0 : Number(value) };
    return { type, id: this.builder.emitConst(constant, irTypeOf(kind)) };
  }

  words(operator: IrBinop, left: IrValueId, right: IrValueId): IrValueId {
    return this.builder.emitBinary(operator, left, right, I32);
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
    return { type, id: this.calculate(CALCULATIONS[operator], kind, isUnsigned(type), a, b) };
  }

  /** The operands of a comparison of addresses can also be integers, such as the zero of `NULL`. */
  comparison(operator: ComparisonOperator, left: CValue, right: CValue, at: Node): CValue<ScalarType> {
    if (!isScalar(left.type) || !isScalar(right.type))
      refuse(`${operator} does not work on ${describe(left.type)} and ${describe(right.type)}`, at);
    const type = isArithmetic(left.type) && isArithmetic(right.type) ? commonType(left.type, right.type) : UNSIGNED;
    const [a, b] = [this.converted(left, type, at).id, this.converted(right, type, at).id];
    return { type: INT, id: this.calculate(COMPARISONS[operator], kindOf(type), isUnsigned(type), a, b) };
  }

  /** Whether the value is not zero, as an i32 that is zero or one. */
  truth({ type, id }: CValue, at: Node): IrValueId {
    if (!isScalar(type)) refuse(`${describe(type)} is neither true nor false`, at);
    return this.binary("ne", kindOf(type), id, this.number(0, type).id);
  }

  converted<T extends CType>(value: CValue, type: T, at: Node): CValue<T> {
    if (value.type === type) return value as CValue<T>;
    const { type: from, id } = value;
    if (type.kind === "void") return { type, id };
    if (from.kind === "struct" && type.kind === "struct" && from.name === type.name && from.size === type.size)
      return { type, id };
    if (!isScalar(from) || !isScalar(type)) refuse(`${describe(from)} cannot become ${describe(type)}`, at);
    if (type.kind === "integer" && type.name === "_Bool") return { type, id: this.truth(value, at) };
    const crossesPointer =
      (from.kind === "floating" && type.kind === "pointer") || (from.kind === "pointer" && type.kind === "floating");
    if (crossesPointer) refuse(`${describe(from)} cannot become ${describe(type)}`, at);
    return { type, id: this.convertedNumber(id, from, type) };
  }

  private convertedNumber(id: IrValueId, from: ScalarType, to: ScalarType): IrValueId {
    const [source, target] = [kindOf(from), kindOf(to)];
    const wide = this.changedKind(id, source, target, isUnsigned(isFloat(source) ? to : from));
    if (to.kind !== "integer" || to.size >= 4) return wide;
    const keeps =
      from.kind === "integer" &&
      from.size <= to.size &&
      (from.signed === to.signed || (from.size < to.size && !from.signed));
    return keeps ? wide : this.lowBits(wide, to.size * 8, to.signed);
  }

  negative({ type: given, id }: CValue, at: Node): CValue {
    if (!isArithmetic(given)) refuse(`- does not work on ${describe(given)}`, at);
    const type = promoted(given);
    if (type.kind === "integer") return this.arithmetic("-", this.number(0, type), { type: given, id }, at);
    const kind = kindOf(type);
    return { type, id: this.unary(kind === "f32" ? "f32.neg" : "f64.neg", id, kind) };
  }
}
