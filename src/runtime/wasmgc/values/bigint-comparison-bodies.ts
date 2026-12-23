// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8349) The orderings of a BigInt the comparisons read (§7.2.13 IsLessThan, §7.2.14 IsLooselyEqual), each answered
 * as an f64: -1, 0 or 1. Against another BigInt it is the carriers' exact ordering (`bigint-carrier-body.ts`). Against
 * a Number it is the comparison of the two mathematical values (§6.1.6.2.14 step "ℝ(x) < ℝ(y)"), never of the BigInt
 * rounded to a double: NaN where the Number is NaN, else the BigInt's magnitude against the Number's integral part,
 * limb by limb, and the Number's fraction where those agree.
 */
import type { FuncHandle, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { compareMagnitudes, readMagnitude, trimLength, type Magnitude } from "./bigint-arithmetic-bodies.js";
import type { BigIntCarrierTypes } from "./bigint-carrier-body.js";
import { f64Const, i32Const, i64Const, ifEmpty, localGet, localSet, localSlotTable } from "./emit-idioms.js";

type Definition = { readonly locals: LocalDef[]; readonly body: NeutralInstr[] };

const I32: ValType = { kind: "i32" };
const I64: ValType = { kind: "i64" };
const F64: ValType = { kind: "f64" };
const answer = (value: NeutralInstr[]): NeutralInstr[] => [...value, { op: "return" }];
const X = 1;

/** `(externref, externref) -> f64`: the ordering of the BigInt carriers params 0 and 1, by `order` (anyref pair). */
export function buildBigIntCompareDefinition(order: FuncHandle): Definition {
  const operand = (index: number): NeutralInstr[] => [{ op: "local.get", index }, { op: "value.to_object" }];
  return {
    locals: [],
    body: [...operand(0), ...operand(1), { op: "call", funcIdx: order }, { op: "f64.convert_i32_s" }],
  };
}

function compareNumberSlots(types: BigIntCarrierTypes) {
  const limbs: ValType = { kind: "ref_null", typeIdx: types.limbs };
  return localSlotTable(2, {
    A: { name: "a", type: { kind: "anyref" } },
    NEG_A: { name: "negA", type: I32 },
    MAG_A: { name: "magA", type: limbs },
    LEN_A: { name: "lenA", type: I32 },
    NEG_X: { name: "negX", type: I32 },
    MAG_X: { name: "magX", type: limbs },
    LEN_X: { name: "lenX", type: I32 },
    I: { name: "i", type: I32 },
    ORDER: { name: "order", type: I32 },
    WHOLE: { name: "whole", type: F64 },
    EXPONENT: { name: "exponent", type: I32 },
    FIRST: { name: "first", type: I32 },
    MANTISSA: { name: "mantissa", type: I64 },
    LOW: { name: "low", type: I64 },
    HIGH: { name: "high", type: I64 },
  });
}
type Slots = ReturnType<typeof compareNumberSlots>["at"];

/**
 * The magnitude of the finite integral f64 in `WHOLE`, into `MAG_X` / `LEN_X`: its 53-bit significand shifted by its
 * exponent, which spans at most three limbs starting at limb `exponent / 32`.
 */
function wholeMagnitude(types: BigIntCarrierTypes, at: Slots): NeutralInstr[] {
  const storeLimb = (offset: number, value: NeutralInstr[]): NeutralInstr[] => [
    localGet(at.MAG_X),
    localGet(at.FIRST),
    i32Const(offset),
    { op: "i32.add" },
    ...value,
    { op: "i32.wrap_i64" },
    { op: "sequence.set", type: types.limbs },
  ];
  const shift = (local: number, by: NeutralInstr[], op: "i64.shl" | "i64.shr_u"): NeutralInstr[] => [
    localGet(local),
    ...by,
    { op: "i64.extend_i32_u" },
    { op },
  ];
  const withinLimb: NeutralInstr[] = [localGet(at.EXPONENT), i32Const(31), { op: "i32.and" }];
  return [
    localGet(at.WHOLE),
    { op: "f64.abs" },
    { op: "i64.reinterpret_f64" },
    localSet(at.LOW),
    localGet(at.LOW),
    i64Const((1n << 52n) - 1n),
    { op: "i64.and" },
    i64Const(1n << 52n),
    { op: "i64.or" },
    localSet(at.MANTISSA),
    localGet(at.LOW),
    i64Const(52n),
    { op: "i64.shr_u" },
    { op: "i32.wrap_i64" },
    i32Const(1075),
    { op: "i32.sub" },
    localSet(at.EXPONENT),
    localGet(at.WHOLE),
    { op: "f64.abs" },
    f64Const(1),
    { op: "f64.lt" },
    ifEmpty(
      [i64Const(0n), localSet(at.LOW)],
      [
        localGet(at.EXPONENT),
        i32Const(0),
        { op: "i32.lt_s" },
        ifEmpty(
          [
            ...shift(at.MANTISSA, [i32Const(0), localGet(at.EXPONENT), { op: "i32.sub" }], "i64.shr_u"),
            localSet(at.LOW),
          ],
          [
            localGet(at.EXPONENT),
            i32Const(5),
            { op: "i32.shr_u" },
            localSet(at.FIRST),
            ...shift(at.MANTISSA, withinLimb, "i64.shl"),
            localSet(at.LOW),
            // The bits shifted out above bit 63: `mantissa >> (64 - s)`, written so that s = 0 shifts everything out.
            localGet(at.MANTISSA),
            i64Const(1n),
            { op: "i64.shr_u" },
            localSet(at.HIGH),
            ...shift(at.HIGH, [i32Const(63), ...withinLimb, { op: "i32.sub" }], "i64.shr_u"),
            localSet(at.HIGH),
          ],
        ),
      ],
    ),
    localGet(at.FIRST),
    i32Const(3),
    { op: "i32.add" },
    { op: "sequence.new_default", type: types.limbs },
    localSet(at.MAG_X),
    ...storeLimb(0, [localGet(at.LOW)]),
    ...storeLimb(1, [localGet(at.LOW), i64Const(32n), { op: "i64.shr_u" }]),
    ...storeLimb(2, [localGet(at.HIGH)]),
    localGet(at.MAG_X),
    { op: "sequence.length" },
    localSet(at.LEN_X),
    ...trimLength(types, at.MAG_X, at.LEN_X),
  ];
}

/** `(externref, f64) -> f64`: the ordering of the BigInt carrier param 0 against the Number param 1, or NaN. */
export function buildBigIntCompareNumberDefinition(types: BigIntCarrierTypes): Definition {
  const { at, locals } = compareNumberSlots(types);
  const a: Magnitude = { limbs: at.MAG_A, length: at.LEN_A };
  const x: Magnitude = { limbs: at.MAG_X, length: at.LEN_X };
  /** `negative ? -value : value` as the f64 answer. */
  const signed = (value: NeutralInstr[]): NeutralInstr[] => [
    i32Const(0),
    ...value,
    { op: "i32.sub" },
    ...value,
    localGet(at.NEG_A),
    { op: "select" },
    { op: "f64.convert_i32_s" },
  ];
  const fraction: NeutralInstr[] = [localGet(X), localGet(at.WHOLE), { op: "f64.sub" }];
  return {
    locals,
    body: [
      localGet(X),
      localGet(X),
      { op: "f64.ne" },
      ifEmpty(answer([f64Const(NaN)])),
      localGet(X),
      { op: "f64.abs" },
      f64Const(Infinity),
      { op: "f64.eq" },
      ifEmpty(answer([f64Const(-1), f64Const(1), localGet(X), f64Const(0), { op: "f64.gt" }, { op: "select" }])),
      { op: "local.get", index: 0 },
      { op: "value.to_object" },
      localSet(at.A),
      ...readMagnitude(types, at.A, at.NEG_A, a, at.LOW),
      localGet(X),
      { op: "f64.trunc" },
      localSet(at.WHOLE),
      ...wholeMagnitude(types, at),
      // An integral part of zero has no sign: -0.5 ranks against 0n by its fraction.
      localGet(X),
      f64Const(0),
      { op: "f64.lt" },
      localGet(at.LEN_X),
      i32Const(0),
      { op: "i32.ne" },
      { op: "i32.and" },
      localSet(at.NEG_X),
      localGet(at.NEG_A),
      localGet(at.NEG_X),
      { op: "i32.ne" },
      ifEmpty(answer(signed([i32Const(1)]))),
      ...compareMagnitudes(types, a, x, at.I, at.ORDER),
      localGet(at.ORDER),
      ifEmpty(answer(signed([localGet(at.ORDER)]))),
      ...fraction,
      f64Const(0),
      { op: "f64.lt" },
      ...fraction,
      f64Const(0),
      { op: "f64.gt" },
      { op: "i32.sub" },
      { op: "f64.convert_i32_s" },
    ],
  };
}
