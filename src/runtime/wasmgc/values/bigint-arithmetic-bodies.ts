// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8349) Exact BigInt arithmetic over the canonical narrow / wide carrier (§6.1.6.2): one function
 * `(externref a, externref b, f64 operation) -> externref` whose operands are actual BigInt carriers. Each operand is
 * read as a sign and a base-2^32 magnitude, the operation runs on the magnitudes, and the result is put back in
 * canonical form: a value that fits in i64 is a plain `$BigInt`, anything wider a `$BigIntWide` whose magnitude has no
 * leading zero limb (the form carrier equality and ordering rely on). No operation goes through an i64 that could
 * wrap.
 */
import type { Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import { BIGINT_ARITHMETIC, type BigIntArithmetic } from "../../../shared/contracts/bigint-arithmetic.js";
import type { BigIntCarrierTypes } from "./bigint-carrier-body.js";
import { WIDE_FIELD_MAG, WIDE_FIELD_SIGN } from "./bigint-carrier-layouts.js";
import {
  counterLoopInstrs,
  i32Const,
  ifEmpty,
  localGet,
  localSet,
  localSlotTable,
  whileLoopInstrs,
} from "./emit-idioms.js";

const I32: ValType = { kind: "i32" };
const I64: ValType = { kind: "i64" };
const i64Const = (value: bigint): Instr => ({ op: "i64.const", value });

/** A magnitude held in locals: its limbs (least significant first) and how many of them are significant. */
export interface Magnitude {
  readonly limbs: number;
  readonly length: number;
}

/** `limbs[index]` of `magnitude` as an unsigned i64, or 0 past its significant limbs. */
function limbOrZero(types: BigIntCarrierTypes, magnitude: Magnitude, index: Instr[]): Instr[] {
  return [
    ...index,
    localGet(magnitude.length),
    { op: "i32.lt_u" },
    {
      op: "if",
      blockType: { kind: "val", type: I64 },
      then: [
        localGet(magnitude.limbs),
        ...index,
        { op: "array.get", typeIdx: types.limbs },
        { op: "i64.extend_i32_u" },
      ],
      else: [i64Const(0n)],
    },
  ];
}

/** Drop the leading zero limbs of `limbs[0..length)` from the count in `length`. */
export function trimLength(types: BigIntCarrierTypes, limbs: number, length: number): Instr[] {
  return whileLoopInstrs([
    localGet(length),
    { op: "i32.eqz" },
    { op: "br_if", depth: 1 },
    localGet(limbs),
    localGet(length),
    i32Const(1),
    { op: "i32.sub" },
    { op: "array.get", typeIdx: types.limbs },
    { op: "br_if", depth: 1 },
    localGet(length),
    i32Const(1),
    { op: "i32.sub" },
    localSet(length),
  ]);
}

/**
 * Read the BigInt carrier in the anyref local `carrier` as a sign (`negative`, 0 or 1) and a magnitude. A wide
 * carrier lends its own limbs; a narrow one gets two fresh limbs of |value| (`0 - value` as unsigned, so -2^63 too).
 * `scratch` is an i64 local.
 */
export function readMagnitude(
  types: BigIntCarrierTypes,
  carrier: number,
  negative: number,
  magnitude: Magnitude,
  scratch: number,
): Instr[] {
  const wideField = (fieldIdx: number): Instr[] => [
    localGet(carrier),
    { op: "ref.cast", typeIdx: types.wide },
    { op: "struct.get", typeIdx: types.wide, fieldIdx },
  ];
  const storeLimb = (index: number, value: Instr[]): Instr[] => [
    localGet(magnitude.limbs),
    i32Const(index),
    ...value,
    { op: "i32.wrap_i64" },
    { op: "array.set", typeIdx: types.limbs },
  ];
  return [
    localGet(carrier),
    { op: "ref.test", typeIdx: types.wide },
    ifEmpty(
      [
        ...wideField(WIDE_FIELD_SIGN),
        i32Const(0),
        { op: "i32.lt_s" },
        localSet(negative),
        ...wideField(WIDE_FIELD_MAG),
        localSet(magnitude.limbs),
      ],
      [
        localGet(carrier),
        { op: "ref.cast", typeIdx: types.narrow },
        { op: "struct.get", typeIdx: types.narrow, fieldIdx: 0 },
        localSet(scratch),
        localGet(scratch),
        i64Const(0n),
        { op: "i64.lt_s" },
        localSet(negative),
        localGet(negative),
        ifEmpty([i64Const(0n), localGet(scratch), { op: "i64.sub" }, localSet(scratch)]),
        i32Const(2),
        { op: "array.new_default", typeIdx: types.limbs },
        localSet(magnitude.limbs),
        ...storeLimb(0, [localGet(scratch)]),
        ...storeLimb(1, [localGet(scratch), i64Const(32n), { op: "i64.shr_u" }]),
      ],
    ),
    localGet(magnitude.limbs),
    { op: "array.len" },
    localSet(magnitude.length),
    ...trimLength(types, magnitude.limbs, magnitude.length),
  ];
}

/** The ordering of two magnitudes into `result`: -1, 0 or 1. `index` is an i32 local. */
export function compareMagnitudes(
  types: BigIntCarrierTypes,
  a: Magnitude,
  b: Magnitude,
  index: number,
  result: number,
): Instr[] {
  const limb = (magnitude: Magnitude): Instr[] => [
    localGet(magnitude.limbs),
    localGet(index),
    { op: "array.get", typeIdx: types.limbs },
  ];
  /** `result = x > y ? 1 : -1` for unsigned `x != y`. */
  const order = (x: Instr[], y: Instr[]): Instr[] => [
    i32Const(1),
    i32Const(-1),
    ...x,
    ...y,
    { op: "i32.gt_u" },
    { op: "select" },
    localSet(result),
  ];
  return [
    i32Const(0),
    localSet(result),
    localGet(a.length),
    localGet(b.length),
    { op: "i32.ne" },
    ifEmpty(order([localGet(a.length)], [localGet(b.length)]), [
      localGet(a.length),
      localSet(index),
      ...whileLoopInstrs([
        localGet(index),
        { op: "i32.eqz" },
        { op: "br_if", depth: 1 },
        localGet(index),
        i32Const(1),
        { op: "i32.sub" },
        localSet(index),
        ...limb(a),
        ...limb(b),
        { op: "i32.ne" },
        ifEmpty([...order(limb(a), limb(b)), { op: "br", depth: 2 }]),
      ]),
    ]),
  ];
}

/** The locals of the arithmetic function after its three parameters. */
function arithmeticSlots(types: BigIntCarrierTypes) {
  const limbs: ValType = { kind: "ref_null", typeIdx: types.limbs };
  return localSlotTable(3, {
    A: { name: "a", type: { kind: "anyref" } },
    B: { name: "b", type: { kind: "anyref" } },
    NEG_A: { name: "negA", type: I32 },
    NEG_B: { name: "negB", type: I32 },
    MAG_A: { name: "magA", type: limbs },
    MAG_B: { name: "magB", type: limbs },
    LEN_A: { name: "lenA", type: I32 },
    LEN_B: { name: "lenB", type: I32 },
    OUT: { name: "out", type: limbs },
    N: { name: "n", type: I32 },
    I: { name: "i", type: I32 },
    J: { name: "j", type: I32 },
    ORDER: { name: "order", type: I32 },
    NEG: { name: "neg", type: I32 },
    CARRY: { name: "carry", type: I64 },
    T: { name: "t", type: I64 },
    LOW: { name: "low", type: I64 },
    MAG: { name: "mag", type: limbs },
  });
}
type Slots = ReturnType<typeof arithmeticSlots>["at"];

/** `OUT = new limbs[N]`, with `N` computed by `length`. */
function allocate(types: BigIntCarrierTypes, at: Slots, length: Instr[]): Instr[] {
  return [
    ...length,
    localSet(at.N),
    localGet(at.N),
    { op: "array.new_default", typeIdx: types.limbs },
    localSet(at.OUT),
  ];
}

/** `OUT[index] = low 32 bits of T; CARRY = T >> 32` (logical). */
function storeAndCarry(types: BigIntCarrierTypes, at: Slots, index: Instr[]): Instr[] {
  return [
    localGet(at.OUT),
    ...index,
    localGet(at.T),
    { op: "i32.wrap_i64" },
    { op: "array.set", typeIdx: types.limbs },
    localGet(at.T),
    i64Const(32n),
    { op: "i64.shr_u" },
    localSet(at.CARRY),
  ];
}

/** `OUT = x + y`, one limb longer than the longer operand. */
function addMagnitudes(types: BigIntCarrierTypes, at: Slots, x: Magnitude, y: Magnitude): Instr[] {
  const longer: Instr[] = [
    localGet(x.length),
    localGet(y.length),
    localGet(x.length),
    localGet(y.length),
    { op: "i32.gt_u" },
    { op: "select" },
  ];
  return [
    ...allocate(types, at, [...longer, i32Const(1), { op: "i32.add" }]),
    i64Const(0n),
    localSet(at.CARRY),
    i32Const(0),
    localSet(at.I),
    ...counterLoopInstrs({
      i: at.I,
      bound: [localGet(at.N)],
      body: [
        ...limbOrZero(types, x, [localGet(at.I)]),
        ...limbOrZero(types, y, [localGet(at.I)]),
        { op: "i64.add" },
        localGet(at.CARRY),
        { op: "i64.add" },
        localSet(at.T),
        ...storeAndCarry(types, at, [localGet(at.I)]),
      ],
    }),
  ];
}

/** `OUT = x - y` for `x >= y`, as long as `x`. The borrow is the difference's sign bit. */
function subtractMagnitudes(types: BigIntCarrierTypes, at: Slots, x: Magnitude, y: Magnitude): Instr[] {
  return [
    ...allocate(types, at, [localGet(x.length)]),
    i64Const(0n),
    localSet(at.CARRY),
    i32Const(0),
    localSet(at.I),
    ...counterLoopInstrs({
      i: at.I,
      bound: [localGet(at.N)],
      body: [
        ...limbOrZero(types, x, [localGet(at.I)]),
        ...limbOrZero(types, y, [localGet(at.I)]),
        { op: "i64.sub" },
        localGet(at.CARRY),
        { op: "i64.sub" },
        localSet(at.T),
        localGet(at.OUT),
        localGet(at.I),
        localGet(at.T),
        { op: "i32.wrap_i64" },
        { op: "array.set", typeIdx: types.limbs },
        localGet(at.T),
        i64Const(63n),
        { op: "i64.shr_u" },
        localSet(at.CARRY),
      ],
    }),
  ];
}

/** `OUT = x * y`, schoolbook: a limb product plus two limbs never exceeds 64 bits. */
function multiplyMagnitudes(types: BigIntCarrierTypes, at: Slots, x: Magnitude, y: Magnitude): Instr[] {
  const position: Instr[] = [localGet(at.I), localGet(at.J), { op: "i32.add" }];
  const limb = (magnitude: Magnitude, index: number): Instr[] => [
    localGet(magnitude.limbs),
    localGet(index),
    { op: "array.get", typeIdx: types.limbs },
    { op: "i64.extend_i32_u" },
  ];
  return [
    ...allocate(types, at, [localGet(x.length), localGet(y.length), { op: "i32.add" }]),
    i32Const(0),
    localSet(at.I),
    ...counterLoopInstrs({
      i: at.I,
      bound: [localGet(x.length)],
      body: [
        i64Const(0n),
        localSet(at.CARRY),
        i32Const(0),
        localSet(at.J),
        ...counterLoopInstrs({
          i: at.J,
          bound: [localGet(y.length)],
          body: [
            ...limb(x, at.I),
            ...limb(y, at.J),
            { op: "i64.mul" },
            localGet(at.OUT),
            ...position,
            { op: "array.get", typeIdx: types.limbs },
            { op: "i64.extend_i32_u" },
            { op: "i64.add" },
            localGet(at.CARRY),
            { op: "i64.add" },
            localSet(at.T),
            ...storeAndCarry(types, at, position),
          ],
        }),
        localGet(at.OUT),
        localGet(at.I),
        localGet(y.length),
        { op: "i32.add" },
        localGet(at.CARRY),
        { op: "i32.wrap_i64" },
        { op: "array.set", typeIdx: types.limbs },
      ],
    }),
  ];
}

/**
 * The canonical carrier of sign `NEG` and magnitude `OUT[0..N)`, as the function's `externref` answer. `N` is trimmed
 * first; zero is never negative; a magnitude of at most 2^63 - 1, or of 2^63 when negative, is narrow.
 */
function canonicalCarrier(types: BigIntCarrierTypes, at: Slots): Instr[] {
  const out: Magnitude = { limbs: at.OUT, length: at.N };
  const signedLow: Instr[] = [
    i64Const(0n),
    localGet(at.LOW),
    { op: "i64.sub" },
    localGet(at.LOW),
    localGet(at.NEG),
    { op: "select" },
  ];
  const fitsNarrow: Instr[] = [
    localGet(at.N),
    i32Const(2),
    { op: "i32.le_u" },
    localGet(at.LOW),
    i64Const(0n),
    { op: "i64.ge_s" },
    localGet(at.NEG),
    localGet(at.LOW),
    i64Const(-(1n << 63n)),
    { op: "i64.eq" },
    { op: "i32.and" },
    { op: "i32.or" },
    { op: "i32.and" },
  ];
  return [
    ...trimLength(types, at.OUT, at.N),
    localGet(at.N),
    { op: "i32.eqz" },
    ifEmpty([i32Const(0), localSet(at.NEG)]),
    ...limbOrZero(types, out, [i32Const(0)]),
    ...limbOrZero(types, out, [i32Const(1)]),
    i64Const(32n),
    { op: "i64.shl" },
    { op: "i64.or" },
    localSet(at.LOW),
    ...fitsNarrow,
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "externref" } },
      then: [...signedLow, { op: "struct.new", typeIdx: types.narrow }, { op: "extern.convert_any" }],
      else: [
        localGet(at.N),
        { op: "array.new_default", typeIdx: types.limbs },
        localSet(at.MAG),
        localGet(at.MAG),
        i32Const(0),
        localGet(at.OUT),
        i32Const(0),
        localGet(at.N),
        { op: "array.copy", dstTypeIdx: types.limbs, srcTypeIdx: types.limbs },
        ...signedLow,
        i32Const(1),
        localGet(at.NEG),
        i32Const(1),
        { op: "i32.shl" },
        { op: "i32.sub" },
        localGet(at.MAG),
        { op: "ref.as_non_null" },
        { op: "struct.new", typeIdx: types.wide },
        { op: "extern.convert_any" },
      ],
    },
  ];
}

/**
 * `(externref, externref, f64) -> externref`: `a <operation> b` of the BigInt carriers params 0 and 1, the operation
 * a {@link BIGINT_ARITHMETIC} value. A sum of two signs that differ is the larger magnitude less the smaller, under the
 * larger one's sign; a subtraction is the sum with `b`'s sign flipped.
 */
export function buildBigIntArithmeticDefinition(types: BigIntCarrierTypes): { locals: LocalDef[]; body: Instr[] } {
  const { at, locals } = arithmeticSlots(types);
  const a: Magnitude = { limbs: at.MAG_A, length: at.LEN_A };
  const b: Magnitude = { limbs: at.MAG_B, length: at.LEN_B };
  const operationIs = (operation: BigIntArithmetic): Instr[] => [
    { op: "local.get", index: 2 },
    { op: "f64.const", value: BIGINT_ARITHMETIC[operation] },
    { op: "f64.eq" },
  ];
  const differenceUnder = (sign: number, x: Magnitude, y: Magnitude): Instr[] => [
    ...subtractMagnitudes(types, at, x, y),
    localGet(sign),
    localSet(at.NEG),
  ];
  const sum: Instr[] = [
    localGet(at.NEG_B),
    ...operationIs("subtract"),
    { op: "i32.xor" },
    localSet(at.NEG_B),
    localGet(at.NEG_A),
    localGet(at.NEG_B),
    { op: "i32.eq" },
    ifEmpty(
      [...addMagnitudes(types, at, a, b), localGet(at.NEG_A), localSet(at.NEG)],
      [
        ...compareMagnitudes(types, a, b, at.I, at.ORDER),
        localGet(at.ORDER),
        i32Const(0),
        { op: "i32.ge_s" },
        ifEmpty(differenceUnder(at.NEG_A, a, b), differenceUnder(at.NEG_B, b, a)),
      ],
    ),
  ];
  const product: Instr[] = [
    ...multiplyMagnitudes(types, at, a, b),
    localGet(at.NEG_A),
    localGet(at.NEG_B),
    { op: "i32.xor" },
    localSet(at.NEG),
  ];
  const operand = (param: number, local: number): Instr[] => [
    { op: "local.get", index: param },
    { op: "any.convert_extern" },
    localSet(local),
  ];
  return {
    locals,
    body: [
      ...operand(0, at.A),
      ...operand(1, at.B),
      ...readMagnitude(types, at.A, at.NEG_A, a, at.T),
      ...readMagnitude(types, at.B, at.NEG_B, b, at.T),
      ...operationIs("multiply"),
      ifEmpty(product, sum),
      ...canonicalCarrier(types, at),
    ],
  };
}
