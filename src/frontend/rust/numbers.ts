// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Writes the arithmetic of Rust's numbers as IR. A number of 8 or 16 bits is an i32 that has its value. */
import type { IrFunctionBuilder } from "../../ir/builder.js";
import type { NumberKind as Carrier } from "../../ir/core/machine-operators.js";
import type { MemoryAccess } from "../../ir/core/memory-access.js";
import type { IrBinop, IrInstr, IrUnop, IrValueId } from "../../ir/core/nodes.js";
import { irTypeOf } from "../addressed-module.js";
import type { NumberKind } from "./mir.js";

interface Form {
  readonly carrier: Carrier;
  readonly access: MemoryAccess;
  /** Of a number that does not fill its carrier. */
  readonly narrow?: { readonly bits: 8 | 16; readonly signed: boolean };
}

const FORMS: Readonly<Record<NumberKind, Form>> = {
  u8: { carrier: "i32", access: "uint8", narrow: { bits: 8, signed: false } },
  i8: { carrier: "i32", access: "int8", narrow: { bits: 8, signed: true } },
  u16: { carrier: "i32", access: "uint16", narrow: { bits: 16, signed: false } },
  i16: { carrier: "i32", access: "int16", narrow: { bits: 16, signed: true } },
  i32: { carrier: "i32", access: "int32" },
  i64: { carrier: "i64", access: "int64" },
  f32: { carrier: "f32", access: "float32" },
  f64: { carrier: "f64", access: "float64" },
};

export const carrierOf = (kind: NumberKind): Carrier => FORMS[kind].carrier;
export const accessOf = (kind: NumberKind): MemoryAccess => FORMS[kind].access;
export const bitsOf = (kind: NumberKind): number => FORMS[kind].narrow?.bits ?? Number(kind.slice(1));
export const isFloat = (kind: NumberKind): boolean => kind === "f32" || kind === "f64";

/** `i32.and` and its siblings are the operators of truth values in the IR; these are those of bits. */
const BITS_OF_WORDS: Readonly<Record<string, IrBinop>> = {
  shl: "js.shl",
  shr_s: "js.shr_s",
  shr_u: "js.shr_u",
  and: "js.bitand",
  or: "js.bitor",
  xor: "js.bitxor",
};

export type { Carrier };

const COMPARISON = /^(?:eq|ne|lt|le|gt|ge)(?:_[su])?$/;
const I32 = irTypeOf("i32");

/** An integer with its sign rule; the carrier does not know it. */
export interface Integer {
  readonly kind: NumberKind;
  readonly signed: boolean;
}

export class Numbers {
  constructor(readonly builder: IrFunctionBuilder) {}

  /** The instructions that `write` writes, in a list of their own. */
  readonly inside = (write: () => void): IrInstr[] => this.builder.collectBodyInstrs(write);

  /** The i32 that holds the number of up to 32 bits whose bits are `bits`. */
  numberOf(kind: NumberKind, bits: string | bigint | number): number {
    const { narrow } = FORMS[kind];
    const value = BigInt(bits);
    return Number(narrow?.signed === false ? BigInt.asUintN(narrow.bits, value) : BigInt.asIntN(bitsOf(kind), value));
  }

  /** The number whose bits are `bits`, as decimal text. */
  constant(kind: NumberKind, bits: string | bigint | number): IrValueId {
    const { carrier } = FORMS[kind];
    const value = BigInt(bits);
    const type = irTypeOf(carrier);
    if (carrier === "i64") return this.builder.emitConst({ kind: carrier, value: BigInt.asIntN(64, value) }, type);
    if (carrier === "i32") return this.builder.emitConst({ kind: carrier, value: this.numberOf(kind, bits) }, type);
    return this.floatOfBits(carrier, value);
  }

  /** The bits of a NaN say more than a number of JavaScript keeps. */
  private floatOfBits(carrier: "f32" | "f64", bits: bigint): IrValueId {
    const view = new DataView(new ArrayBuffer(8));
    if (carrier === "f32") view.setUint32(0, Number(bits));
    else view.setBigUint64(0, bits);
    const value = carrier === "f32" ? view.getFloat32(0) : view.getFloat64(0);
    if (!Number.isNaN(value)) return this.float(carrier, value);
    return carrier === "f32"
      ? this.unary("f32.reinterpret_i32", this.constant("i32", bits), "f32")
      : this.unary("f64.reinterpret_i64", this.constant("i64", bits), "f64");
  }

  float(kind: "f32" | "f64", value: number): IrValueId {
    return this.builder.emitConst({ kind, value }, irTypeOf(kind));
  }

  word(value: number): IrValueId {
    return this.constant("i32", value);
  }

  unary(operator: IrUnop, value: IrValueId, result: Carrier): IrValueId {
    return this.builder.emitUnary(operator, value, irTypeOf(result));
  }

  /** `name` is that of the Wasm instruction without the kind of the operands. */
  binary(name: string, carrier: Carrier, left: IrValueId, right: IrValueId): IrValueId {
    const operator = (carrier === "i32" && BITS_OF_WORDS[name]) || (`${carrier}.${name}` as IrBinop);
    return this.builder.emitBinary(operator, left, right, COMPARISON.test(name) ? I32 : irTypeOf(carrier));
  }

  add(left: IrValueId, right: IrValueId): IrValueId {
    return this.binary("add", "i32", left, right);
  }

  /** The value `by` bytes behind an address. */
  moved(address: IrValueId, by: number): IrValueId {
    return by === 0 ? address : this.add(address, this.word(by));
  }

  scaled(count: IrValueId, size: number): IrValueId {
    return size === 1 ? count : this.binary("mul", "i32", count, this.word(size));
  }

  /** The next multiple of `to`, a power of two. */
  roundedUp(value: IrValueId, to: IrValueId): IrValueId {
    const last = this.add(value, this.add(to, this.word(-1)));
    return this.binary("and", "i32", last, this.binary("sub", "i32", this.word(0), to));
  }

  select(condition: IrValueId, whenTrue: IrValueId, whenFalse: IrValueId, carrier: Carrier): IrValueId {
    return this.builder.emitSelect(condition, whenTrue, whenFalse, irTypeOf(carrier));
  }

  /** `select` for a number of a kind. */
  pick(condition: IrValueId, whenTrue: IrValueId, whenFalse: IrValueId, kind: NumberKind): IrValueId {
    return this.select(condition, whenTrue, whenFalse, carrierOf(kind));
  }

  not(condition: IrValueId): IrValueId {
    return this.unary("i32.eqz", condition, "i32");
  }

  isZero(value: IrValueId, carrier: "i32" | "i64"): IrValueId {
    return carrier === "i32" ? this.not(value) : this.binary("eq", "i64", value, this.constant("i64", 0));
  }

  /** The low bits of an i32 as a number of that kind. */
  narrowed(kind: NumberKind, value: IrValueId): IrValueId {
    const { narrow } = FORMS[kind];
    if (!narrow) return value;
    if (!narrow.signed) return this.binary("and", "i32", value, this.word(2 ** narrow.bits - 1));
    const unused = this.word(32 - narrow.bits);
    return this.binary("shr_s", "i32", this.binary("shl", "i32", value, unused), unused);
  }

  /** The number of kind `to` whose bits are those of `value`. */
  sameBits(value: IrValueId, from: NumberKind, to: NumberKind): IrValueId {
    if (from === to) return value;
    const [source, target] = [carrierOf(from), carrierOf(to)];
    if (source === target) return this.narrowed(to, value);
    return this.unary(`${target}.reinterpret_${source}` as IrUnop, value, target);
  }

  /** An integer as another one: its low bits, or extended by its own sign. */
  integerAs(value: IrValueId, from: Integer, to: NumberKind): IrValueId {
    const [source, target] = [carrierOf(from.kind), carrierOf(to)];
    if (source === "i64" && target === "i32") return this.narrowed(to, this.unary("i32.wrap_i64", value, "i32"));
    if (source === "i32" && target === "i64")
      return this.unary(from.signed ? "i64.extend_i32_s" : "i64.extend_i32_u", value, "i64");
    return from.kind === to ? value : this.narrowed(to, value);
  }

  integerAsFloat(value: IrValueId, from: Integer, to: "f32" | "f64"): IrValueId {
    const operator = `${to}.convert_${carrierOf(from.kind)}_${from.signed ? "s" : "u"}`;
    return this.unary(operator as IrUnop, value, to);
  }

  /** The nearest integer towards zero; the smallest or largest where it does not fit, and zero for a NaN. */
  floatAsInteger(value: IrValueId, from: "f32" | "f64", to: Integer): IrValueId {
    const wide = from === "f32" ? this.unary("f64.promote_f32", value, "f64") : value;
    const carrier = carrierOf(to.kind);
    const id = this.unary(`${carrier}.trunc_sat_f64_${to.signed ? "s" : "u"}` as IrUnop, wide, carrier);
    const { narrow } = FORMS[to.kind];
    if (!narrow) return id;
    const largest = 2 ** (narrow.bits - (to.signed ? 1 : 0)) - 1;
    const order = to.signed ? "_s" : "_u";
    const below = this.limited(id, largest, `lt${order}`);
    return to.signed ? this.limited(below, -largest - 1, "gt_s") : below;
  }

  private limited(value: IrValueId, limit: number, keeps: string): IrValueId {
    const bound = this.word(limit);
    return this.select(this.binary(keeps, "i32", value, bound), value, bound, "i32");
  }

  floatAs(value: IrValueId, from: NumberKind, to: NumberKind): IrValueId {
    if (from === to) return value;
    return from === "f32" ? this.unary("f64.promote_f32", value, "f64") : this.unary("f32.demote_f64", value, "f32");
  }
}
