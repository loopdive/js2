// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7732) The Prepared realm's BigInt rows over the canonical narrow / wide carrier: StringToBigInt of a native string
 * (the carrier, or null where the string is no StringIntegerLiteral), NumberToBigInt of an integral f64, and the format of a carrier in a radix. Each composes the shared exact builders; none parses or
 * formats a second time.
 */
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { I32, I64, canonicalCarrier, resultLocals } from "./bigint-arithmetic-bodies.js";
import type { BigIntCarrierTypes } from "./bigint-carrier-body.js";
import { boxBigIntInstrs } from "./bigint-primitive-bodies.js";
import { buildExactBigIntFromStringBody, buildExactBigIntFromStringLocals } from "./bigint-wide-parse-body.js";
import { f64Const, i32Const, i64Const, ifEmpty, localGet, localSet, localSlotTable } from "./emit-idioms.js";
import { buildStringToBigIntBody, buildStringToBigIntLocals } from "./string-to-bigint-body.js";
import type { NativeStringLayout } from "./string-layouts.js";

type Definition = { readonly locals: LocalDef[]; readonly body: NeutralInstr[] };

// Locals of `bigint-from-string` (param 0 is the native string): the operand, the validated low 64 bits, the
// validator's slots (its flat string first, which the exact scan reads), then the exact scan's.
const OPERAND = 1;
const LOW64 = 2;
const VALIDATOR = 3;

/** `(externref) -> externref`: the exact canonical carrier of the native string param 0, or null. */
export function buildBigIntFromStringDefinition(
  layout: NativeStringLayout,
  flatten: FuncHandle,
  carriers: BigIntCarrierTypes,
): Definition {
  const validator = buildStringToBigIntLocals(layout);
  const invalid: NeutralInstr[] = [{ op: "value.null" }, { op: "return" }];
  return {
    locals: [
      { name: "operand", type: { kind: "anyref" } },
      { name: "low64", type: { kind: "i64" } },
      ...validator,
      ...buildExactBigIntFromStringLocals(layout, carriers),
    ],
    body: [
      { op: "local.get", index: 0 },
      { op: "value.to_object" },
      { op: "local.set", index: OPERAND },
      ...buildStringToBigIntBody(layout, flatten, OPERAND, VALIDATOR, invalid),
      { op: "local.set", index: LOW64 },
      ...buildExactBigIntFromStringBody(layout, carriers, VALIDATOR, LOW64, VALIDATOR + validator.length),
    ],
  };
}

/**
 * `(f64) -> externref`: the exact canonical carrier of param 0, an integral number. From 2^63 on, its magnitude is the
 * 53-bit mantissa shifted left by its exponent: three limbs of digits above the limbs of zeros.
 */
export function buildBigIntFromNumberDefinition(carriers: BigIntCarrierTypes): Definition {
  const { at, locals } = localSlotTable(1, {
    ...resultLocals(carriers),
    BITS: { name: "bits", type: I64 },
    SHIFT: { name: "shift", type: I32 },
    FIRST: { name: "first", type: I32 },
  });
  const magnitude: NeutralInstr[] = [localGet(0), { op: "f64.abs" }];
  /** `OUT[FIRST + offset]` = the low 32 bits of `digits`. */
  const setLimb = (offset: number, digits: NeutralInstr[]): NeutralInstr[] => [
    localGet(at.OUT),
    localGet(at.FIRST),
    i32Const(offset),
    { op: "i32.add" },
    ...digits,
    { op: "i32.wrap_i64" },
    { op: "sequence.set", type: carriers.limbs },
  ];
  const aboveFirst: NeutralInstr[] = [
    localGet(at.BITS),
    i32Const(32),
    localGet(at.SHIFT),
    { op: "i32.sub" },
    { op: "i64.extend_i32_u" },
    { op: "i64.shr_u" },
  ];
  return {
    locals,
    body: [
      ...magnitude,
      f64Const(2 ** 63),
      { op: "f64.lt" },
      ifEmpty([
        localGet(0),
        { op: "i64.trunc_sat_f64_s" },
        localSet(at.LOW),
        ...boxBigIntInstrs(carriers.narrow, at.LOW),
        { op: "return" },
      ]),
      ...magnitude,
      { op: "i64.reinterpret_f64" },
      localSet(at.BITS),
      // The exponent of the mantissa read as an integer.
      localGet(at.BITS),
      i64Const(52n),
      { op: "i64.shr_u" },
      { op: "i32.wrap_i64" },
      i32Const(1075),
      { op: "i32.sub" },
      localSet(at.SHIFT),
      localGet(at.BITS),
      i64Const((1n << 52n) - 1n),
      { op: "i64.and" },
      i64Const(1n << 52n),
      { op: "i64.or" },
      localSet(at.BITS),
      localGet(at.SHIFT),
      i32Const(5),
      { op: "i32.shr_u" },
      localSet(at.FIRST),
      localGet(at.SHIFT),
      i32Const(31),
      { op: "i32.and" },
      localSet(at.SHIFT),
      localGet(at.FIRST),
      i32Const(3),
      { op: "i32.add" },
      localSet(at.N),
      localGet(at.N),
      { op: "sequence.new_default", type: carriers.limbs },
      localSet(at.OUT),
      ...setLimb(0, [localGet(at.BITS), localGet(at.SHIFT), { op: "i64.extend_i32_u" }, { op: "i64.shl" }]),
      ...setLimb(1, aboveFirst),
      ...setLimb(2, [...aboveFirst, i64Const(32n), { op: "i64.shr_u" }]),
      localGet(0),
      f64Const(0),
      { op: "f64.lt" },
      localSet(at.NEG),
      ...canonicalCarrier(carriers, at),
    ],
  };
}

/**
 * `(externref, f64) -> externref`: the format of the carrier param 0 in the radix param 1 (an integer 2–36), by the
 * narrow `(i64, i32)` and the wide `(anyref, i32)` formatter.
 */
export function buildBigIntToStringDefinition(
  carriers: BigIntCarrierTypes,
  formatters: { readonly narrow: FuncHandle; readonly wide: FuncHandle },
): Definition {
  const radix: NeutralInstr[] = [{ op: "local.get", index: 1 }, { op: "i32.trunc_sat_f64_s" }];
  return {
    locals: [{ name: "carrier", type: { kind: "anyref" } }],
    body: [
      { op: "local.get", index: 0 },
      { op: "value.to_object" },
      { op: "local.tee", index: 2 },
      { op: "object.is", type: carriers.wide },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "externref" } },
        then: [{ op: "local.get", index: 2 }, ...radix, { op: "call", funcIdx: formatters.wide }],
        else: [
          { op: "local.get", index: 2 },
          { op: "object.as", type: carriers.narrow },
          { op: "record.get", type: carriers.narrow, field: 0 },
          ...radix,
          { op: "call", funcIdx: formatters.narrow },
        ],
      },
    ],
  };
}
