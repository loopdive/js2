// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Writes the arithmetic of numbers with a width as IR, for the frontends of languages whose types have one. */
import type { IrFunctionBuilder } from "../ir/builder.js";
import type { NumberKind } from "../ir/core/machine-operators.js";
import type { IrBinop, IrInstr, IrUnop, IrValueId } from "../ir/core/nodes.js";
import { irVal } from "../ir/core/types.js";

/** `i32.and` and its siblings are the operators of truth values in the IR; these are those of bits. */
const BITS_OF_WORDS: Readonly<Record<string, IrBinop>> = {
  shl: "js.shl",
  shr_s: "js.shr_s",
  shr_u: "js.shr_u",
  and: "js.bitand",
  or: "js.bitor",
  xor: "js.bitxor",
};
const COMPARISON = /^(?:eq|ne|lt|le|gt|ge)(?:_[su])?$/;
/** The operators of integers that need to know whether these have a sign. */
const HAS_SIGN = /^(?:div|rem|shr|lt|le|gt|ge)$/;

export const irTypeOf = (kind: NumberKind) => irVal({ kind });
export const I32 = irTypeOf("i32");

export const isFloat = (kind: string): kind is "f32" | "f64" => kind === "f32" || kind === "f64";
export const alignedTo = (alignment: number, offset: number): number => Math.ceil(offset / alignment) * alignment;

export class MachineCode {
  constructor(readonly builder: IrFunctionBuilder) {}

  /** The instructions that `write` writes, in a list of their own. */
  readonly inside = (write: () => void): IrInstr[] => this.builder.collectBodyInstrs(write);

  word(value: number): IrValueId {
    return this.builder.emitConst({ kind: "i32", value }, I32);
  }

  unary(operator: IrUnop, value: IrValueId, result: NumberKind): IrValueId {
    return this.builder.emitUnary(operator, value, irTypeOf(result));
  }

  /** `name` is that of the Wasm instruction without the kind of the operands. */
  binary(name: string, kind: NumberKind, left: IrValueId, right: IrValueId): IrValueId {
    const operator = (kind === "i32" && BITS_OF_WORDS[name]) || (`${kind}.${name}` as IrBinop);
    return this.builder.emitBinary(operator, left, right, COMPARISON.test(name) ? I32 : irTypeOf(kind));
  }

  /** `name` also is without the sign rule. */
  calculate(name: string, kind: NumberKind, unsigned: boolean, left: IrValueId, right: IrValueId): IrValueId {
    const hasSign = !isFloat(kind) && HAS_SIGN.test(name);
    return this.binary(hasSign ? `${name}_${unsigned ? "u" : "s"}` : name, kind, left, right);
  }

  /** `unsigned` is about the integer among the two. A float that does not fit becomes the nearest integer. */
  changedKind(id: IrValueId, from: NumberKind, to: NumberKind, unsigned: boolean): IrValueId {
    if (from === to) return id;
    const sign = unsigned ? "u" : "s";
    if (from === "i32" && to === "i64") return this.unary(`i64.extend_i32_${sign}`, id, to);
    if (from === "i64" && to === "i32") return this.unary("i32.wrap_i64", id, to);
    if (from === "f64" && to === "f32") return this.unary("f32.demote_f64", id, to);
    if (from === "f32") return this.changedKind(this.unary("f64.promote_f32", id, "f64"), "f64", to, unsigned);
    if (from === "f64") return this.unary(`${to}.trunc_sat_f64_${sign}` as IrUnop, id, to);
    return this.unary(`${to}.convert_${from}_${sign}` as IrUnop, id, to);
  }

  /** The low `bits` of a word, with the bits above that the narrow type gives it. */
  lowBits(id: IrValueId, bits: number, signed: boolean): IrValueId {
    if (!signed) return this.binary("and", "i32", id, this.word(2 ** bits - 1));
    const unused = this.word(32 - bits);
    return this.binary("shr_s", "i32", this.binary("shl", "i32", id, unused), unused);
  }
}
