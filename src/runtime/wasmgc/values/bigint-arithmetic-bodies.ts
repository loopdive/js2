// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8349) Exact BigInt arithmetic over the canonical narrow / wide carrier (§6.1.6.2): one function
 * `(externref a, externref b, f64 operation) -> externref` whose operands are actual BigInt carriers. Each operand is
 * read as a sign and a base-2^32 magnitude, the operation runs on the magnitudes, and the result is put back in
 * canonical form: a value that fits in i64 is a plain `$BigInt`, anything wider a `$BigIntWide` whose magnitude has no
 * leading zero limb (the form carrier equality and ordering rely on). No operation goes through an i64 that could
 * wrap.
 */
import type { FuncHandle, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { BIGINT_ARITHMETIC, type BigIntArithmetic } from "../../../shared/contracts/bigint-arithmetic.js";
import type { BigIntCarrierTypes } from "./bigint-carrier-body.js";
import { WIDE_FIELD_MAG, WIDE_FIELD_SIGN } from "./bigint-carrier-layouts.js";
import {
  counterLoopInstrs,
  i32Const,
  i64Const,
  ifEmpty,
  localGet,
  localSet,
  localSlotTable,
  whileLoopInstrs,
} from "./emit-idioms.js";

export const I32: ValType = { kind: "i32" };
export const I64: ValType = { kind: "i64" };

/** A magnitude held in locals: its limbs (least significant first) and how many of them are significant. */
export interface Magnitude {
  readonly limbs: number;
  readonly length: number;
}

/** `limbs[index]` of `magnitude` as an unsigned i64, or 0 past its significant limbs. */
export function limbOrZero(types: BigIntCarrierTypes, magnitude: Magnitude, index: NeutralInstr[]): NeutralInstr[] {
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
        { op: "sequence.get", type: types.limbs },
        { op: "i64.extend_i32_u" },
      ],
      else: [i64Const(0n)],
    },
  ];
}

/** Drop the leading zero limbs of `limbs[0..length)` from the count in `length`. */
export function trimLength(types: BigIntCarrierTypes, limbs: number, length: number): NeutralInstr[] {
  return whileLoopInstrs([
    localGet(length),
    { op: "i32.eqz" },
    { op: "br_if", depth: 1 },
    localGet(limbs),
    localGet(length),
    i32Const(1),
    { op: "i32.sub" },
    { op: "sequence.get", type: types.limbs },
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
): NeutralInstr[] {
  const wideField = (fieldIdx: number): NeutralInstr[] => [
    localGet(carrier),
    { op: "object.as", type: types.wide },
    { op: "record.get", type: types.wide, field: fieldIdx },
  ];
  const storeLimb = (index: number, value: NeutralInstr[]): NeutralInstr[] => [
    localGet(magnitude.limbs),
    i32Const(index),
    ...value,
    { op: "i32.wrap_i64" },
    { op: "sequence.set", type: types.limbs },
  ];
  return [
    localGet(carrier),
    { op: "object.is", type: types.wide },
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
        { op: "object.as", type: types.narrow },
        { op: "record.get", type: types.narrow, field: 0 },
        localSet(scratch),
        localGet(scratch),
        i64Const(0n),
        { op: "i64.lt_s" },
        localSet(negative),
        localGet(negative),
        ifEmpty([i64Const(0n), localGet(scratch), { op: "i64.sub" }, localSet(scratch)]),
        i32Const(2),
        { op: "sequence.new_default", type: types.limbs },
        localSet(magnitude.limbs),
        ...storeLimb(0, [localGet(scratch)]),
        ...storeLimb(1, [localGet(scratch), i64Const(32n), { op: "i64.shr_u" }]),
      ],
    ),
    localGet(magnitude.limbs),
    { op: "sequence.length" },
    localSet(magnitude.length),
    ...trimLength(types, magnitude.limbs, magnitude.length),
  ];
}

/** `result = x > y ? 1 : -1` for unsigned `type` values `x != y`. */
const order = (type: "i32" | "i64", x: NeutralInstr[], y: NeutralInstr[], result: number): NeutralInstr[] => [
  i32Const(1),
  i32Const(-1),
  ...x,
  ...y,
  { op: `${type}.gt_u` },
  { op: "select" },
  localSet(result),
];

/**
 * The ordering of the limbs of `x` and `y` below `top`, from the highest down to the first that differs, into
 * `result`: -1, 0 or 1. `index` is an i32 local; a limb past a magnitude's length reads as 0.
 */
export function compareLimbsBelow(
  types: BigIntCarrierTypes,
  top: NeutralInstr[],
  x: Magnitude,
  y: Magnitude,
  index: number,
  result: number,
): NeutralInstr[] {
  const limb = (magnitude: Magnitude): NeutralInstr[] => limbOrZero(types, magnitude, [localGet(index)]);
  return [
    i32Const(0),
    localSet(result),
    ...top,
    localSet(index),
    ...whileLoopInstrs([
      localGet(index),
      { op: "i32.eqz" },
      { op: "br_if", depth: 1 },
      localGet(index),
      i32Const(1),
      { op: "i32.sub" },
      localSet(index),
      ...limb(x),
      ...limb(y),
      { op: "i64.ne" },
      ifEmpty([...order("i64", limb(x), limb(y), result), { op: "br", depth: 2 }]),
    ]),
  ];
}

/** The ordering of two trimmed magnitudes into `result`: -1, 0 or 1. `index` is an i32 local. */
export function compareMagnitudes(
  types: BigIntCarrierTypes,
  a: Magnitude,
  b: Magnitude,
  index: number,
  result: number,
): NeutralInstr[] {
  return [
    localGet(a.length),
    localGet(b.length),
    { op: "i32.ne" },
    ifEmpty(
      order("i32", [localGet(a.length)], [localGet(b.length)], result),
      compareLimbsBelow(types, [localGet(a.length)], a, b, index, result),
    ),
  ];
}

/** The locals {@link canonicalCarrier} reads and writes. */
export interface ResultSlots {
  /** The result's limbs, its significant length and its sign. */
  readonly OUT: number;
  readonly N: number;
  readonly NEG: number;
  /** Scratch: the low 64 bits and the wide carrier's exact-length magnitude. */
  readonly LOW: number;
  readonly MAG: number;
}

/** The definitions of {@link ResultSlots}, for a function's {@link localSlotTable}. */
export function resultLocals(types: BigIntCarrierTypes): { readonly [P in keyof ResultSlots]: LocalDef } {
  const limbs: ValType = { kind: "ref_null", typeIdx: types.limbs };
  return {
    OUT: { name: "out", type: limbs },
    MAG: { name: "mag", type: limbs },
    N: { name: "n", type: I32 },
    NEG: { name: "neg", type: I32 },
    LOW: { name: "low", type: I64 },
  };
}

/** The locals every function over two BigInt operands has, as {@link operandSlots} lays them out. */
export interface OperandSlots extends ResultSlots {
  readonly NEG_A: number;
  readonly NEG_B: number;
  readonly MAG_A: number;
  readonly MAG_B: number;
  readonly LEN_A: number;
  readonly LEN_B: number;
  /** A scratch i64. */
  readonly T: number;
}

/**
 * The locals of a function `(a, b, operation)` over two BigInt operands, after its three parameters: the operands'
 * signs and magnitudes, the result, and `extra` of its own.
 */
export function operandSlots<K extends string>(types: BigIntCarrierTypes, extra: { readonly [P in K]: LocalDef }) {
  const limbs: ValType = { kind: "ref_null", typeIdx: types.limbs };
  return localSlotTable<keyof OperandSlots | K>(3, {
    NEG_A: { name: "negA", type: I32 },
    NEG_B: { name: "negB", type: I32 },
    MAG_A: { name: "magA", type: limbs },
    MAG_B: { name: "magB", type: limbs },
    LEN_A: { name: "lenA", type: I32 },
    LEN_B: { name: "lenB", type: I32 },
    ...resultLocals(types),
    T: { name: "t", type: I64 },
    ...extra,
  } as { readonly [P in keyof OperandSlots | K]: LocalDef });
}

/** The operands' magnitudes as {@link operandSlots} holds them. */
export const operandMagnitudes = (at: OperandSlots): { readonly a: Magnitude; readonly b: Magnitude } => ({
  a: { limbs: at.MAG_A, length: at.LEN_A },
  b: { limbs: at.MAG_B, length: at.LEN_B },
});

/** Read the carriers in the anyref locals `a` and `b` into the operand slots ({@link readMagnitude}). */
export function readOperands(types: BigIntCarrierTypes, at: OperandSlots, a: number, b: number): NeutralInstr[] {
  const magnitudes = operandMagnitudes(at);
  return [
    ...readMagnitude(types, a, at.NEG_A, magnitudes.a, at.T),
    ...readMagnitude(types, b, at.NEG_B, magnitudes.b, at.T),
  ];
}

const arithmeticSlots = (types: BigIntCarrierTypes) =>
  operandSlots(types, {
    A: { name: "a", type: { kind: "anyref" } },
    B: { name: "b", type: { kind: "anyref" } },
    I: { name: "i", type: I32 },
    J: { name: "j", type: I32 },
    ORDER: { name: "order", type: I32 },
    CARRY: { name: "carry", type: I64 },
  });
/** The locals of a carry or borrow loop: its counter, and `T` and `CARRY` of {@link storeAndCarry}. */
export type CarryLoopSlots = Pick<OperandSlots, "T"> & { readonly I: number; readonly CARRY: number };
/** The loop locals the magnitude operations below use, beside the result's. */
export type MagnitudeLoopSlots = Pick<OperandSlots, "OUT" | "N"> & CarryLoopSlots & { readonly J: number };

/** `OUT = new limbs[N]`, with `N` computed by `length`. */
export function allocate(
  types: BigIntCarrierTypes,
  at: Pick<OperandSlots, "OUT" | "N">,
  length: NeutralInstr[],
): NeutralInstr[] {
  return [
    ...length,
    localSet(at.N),
    localGet(at.N),
    { op: "sequence.new_default", type: types.limbs },
    localSet(at.OUT),
  ];
}

/**
 * `target[index] = low 32 bits of T; CARRY = T >> 32` (logical), a sum's carry. With `borrow`, `CARRY` is the
 * sign bit of `T` instead: the borrow of a difference.
 */
export function storeAndCarry(
  types: BigIntCarrierTypes,
  at: Pick<CarryLoopSlots, "T" | "CARRY">,
  target: number,
  index: NeutralInstr[],
  borrow = false,
): NeutralInstr[] {
  return [
    localGet(target),
    ...index,
    localGet(at.T),
    { op: "i32.wrap_i64" },
    { op: "sequence.set", type: types.limbs },
    localGet(at.T),
    i64Const(borrow ? 63n : 32n),
    { op: "i64.shr_u" },
    localSet(at.CARRY),
  ];
}

/** One limb more than the longer of `x` and `y`. */
export const beyondLonger = (x: Magnitude, y: Magnitude): NeutralInstr[] => [
  localGet(x.length),
  localGet(y.length),
  localGet(x.length),
  localGet(y.length),
  { op: "i32.gt_u" },
  { op: "select" },
  i32Const(1),
  { op: "i32.add" },
];

/** `OUT = x + y`, one limb longer than the longer operand. */
function addMagnitudes(types: BigIntCarrierTypes, at: MagnitudeLoopSlots, x: Magnitude, y: Magnitude): NeutralInstr[] {
  return [
    ...allocate(types, at, beyondLonger(x, y)),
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
        ...storeAndCarry(types, at, at.OUT, [localGet(at.I)]),
      ],
    }),
  ];
}

/** `target[0..length) = x - y` for `x >= y`; `target` may be `x`'s own limbs. */
export function subtractInto(
  types: BigIntCarrierTypes,
  at: CarryLoopSlots,
  target: number,
  length: NeutralInstr[],
  x: Magnitude,
  y: Magnitude,
): NeutralInstr[] {
  return [
    i64Const(0n),
    localSet(at.CARRY),
    i32Const(0),
    localSet(at.I),
    ...counterLoopInstrs({
      i: at.I,
      bound: length,
      body: [
        ...limbOrZero(types, x, [localGet(at.I)]),
        ...limbOrZero(types, y, [localGet(at.I)]),
        { op: "i64.sub" },
        localGet(at.CARRY),
        { op: "i64.sub" },
        localSet(at.T),
        ...storeAndCarry(types, at, target, [localGet(at.I)], true),
      ],
    }),
  ];
}

/** `OUT = x - y` for `x >= y`, as long as `x`. */
function subtractMagnitudes(
  types: BigIntCarrierTypes,
  at: MagnitudeLoopSlots,
  x: Magnitude,
  y: Magnitude,
): NeutralInstr[] {
  return [...allocate(types, at, [localGet(x.length)]), ...subtractInto(types, at, at.OUT, [localGet(at.N)], x, y)];
}

/** `OUT = x * y`, schoolbook: a limb product plus two limbs never exceeds 64 bits. */
export function multiplyMagnitudes(
  types: BigIntCarrierTypes,
  at: MagnitudeLoopSlots,
  x: Magnitude,
  y: Magnitude,
): NeutralInstr[] {
  const position: NeutralInstr[] = [localGet(at.I), localGet(at.J), { op: "i32.add" }];
  const limb = (magnitude: Magnitude, index: number): NeutralInstr[] => [
    localGet(magnitude.limbs),
    localGet(index),
    { op: "sequence.get", type: types.limbs },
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
            { op: "sequence.get", type: types.limbs },
            { op: "i64.extend_i32_u" },
            { op: "i64.add" },
            localGet(at.CARRY),
            { op: "i64.add" },
            localSet(at.T),
            ...storeAndCarry(types, at, at.OUT, position),
          ],
        }),
        localGet(at.OUT),
        localGet(at.I),
        localGet(y.length),
        { op: "i32.add" },
        localGet(at.CARRY),
        { op: "i32.wrap_i64" },
        { op: "sequence.set", type: types.limbs },
      ],
    }),
  ];
}

/**
 * The canonical carrier of sign `NEG` and magnitude `OUT[0..N)`, as the function's `externref` answer. `N` is trimmed
 * first; zero is never negative; a magnitude of at most 2^63 - 1, or of 2^63 when negative, is narrow.
 */
export function canonicalCarrier(types: BigIntCarrierTypes, at: ResultSlots): NeutralInstr[] {
  const out: Magnitude = { limbs: at.OUT, length: at.N };
  const signedLow: NeutralInstr[] = [
    i64Const(0n),
    localGet(at.LOW),
    { op: "i64.sub" },
    localGet(at.LOW),
    localGet(at.NEG),
    { op: "select" },
  ];
  const fitsNarrow: NeutralInstr[] = [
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
      then: [...signedLow, { op: "record.new", type: types.narrow }, { op: "value.from_object" }],
      else: [
        localGet(at.N),
        { op: "sequence.new_default", type: types.limbs },
        localSet(at.MAG),
        localGet(at.MAG),
        i32Const(0),
        localGet(at.OUT),
        i32Const(0),
        localGet(at.N),
        { op: "sequence.copy", to: types.limbs, from: types.limbs },
        ...signedLow,
        i32Const(1),
        localGet(at.NEG),
        i32Const(1),
        { op: "i32.shl" },
        { op: "i32.sub" },
        localGet(at.MAG),
        { op: "object.non_null" },
        { op: "record.new", type: types.wide },
        { op: "value.from_object" },
      ],
    },
  ];
}

/** A function the arithmetic function hands an operation to: `(anyref a, anyref b, i32 flag) -> externref`. */
export type BigIntKernelDefinition = { readonly locals: LocalDef[]; readonly body: NeutralInstr[] };
/** The kernel's `flag` parameter, which picks one of its operations. */
export const KERNEL_FLAG = 2;
/** The kernel's answer where the operation throws a RangeError, which its caller raises: null. */
export const NO_ANSWER: NeutralInstr[] = [{ op: "value.null" }, { op: "return" }];
/**
 * The shift count and the exponent past which a result that grows with them counts as too large: this runtime's own
 * limit. V8's is a result of 2^30 bits.
 */
export const MAX_BIT_COUNT = 1n << 24n;

/** An operation the arithmetic function hands to a kernel. */
export interface BigIntArithmeticDelegate {
  readonly operation: BigIntArithmetic;
  readonly handle: FuncHandle;
  readonly flag: number;
}

/**
 * `(externref, externref, f64) -> externref`: `a <operation> b` of the BigInt carriers params 0 and 1, the operation
 * a {@link BIGINT_ARITHMETIC} value. A sum of two signs that differ is the larger magnitude less the smaller, under the
 * larger one's sign; a subtraction is the sum with `b`'s sign flipped. Each of `delegates` answers its own operation.
 */
export function buildBigIntArithmeticDefinition(
  types: BigIntCarrierTypes,
  delegates: readonly BigIntArithmeticDelegate[],
): { locals: LocalDef[]; body: NeutralInstr[] } {
  const { at, locals } = arithmeticSlots(types);
  const { a, b } = operandMagnitudes(at);
  const operationIs = (operation: BigIntArithmetic): NeutralInstr[] => [
    { op: "local.get", index: 2 },
    { op: "f64.const", value: BIGINT_ARITHMETIC[operation] },
    { op: "f64.eq" },
  ];
  const differenceUnder = (sign: number, x: Magnitude, y: Magnitude): NeutralInstr[] => [
    ...subtractMagnitudes(types, at, x, y),
    localGet(sign),
    localSet(at.NEG),
  ];
  const sum: NeutralInstr[] = [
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
  const product: NeutralInstr[] = [
    ...multiplyMagnitudes(types, at, a, b),
    localGet(at.NEG_A),
    localGet(at.NEG_B),
    { op: "i32.xor" },
    localSet(at.NEG),
  ];
  const operand = (param: number, local: number): NeutralInstr[] => [
    { op: "local.get", index: param },
    { op: "value.to_object" },
    localSet(local),
  ];
  return {
    locals,
    body: [
      ...operand(0, at.A),
      ...operand(1, at.B),
      ...delegates.flatMap(({ operation, handle, flag }) => [
        ...operationIs(operation),
        ifEmpty([localGet(at.A), localGet(at.B), i32Const(flag), { op: "call", funcIdx: handle }, { op: "return" }]),
      ]),
      ...readOperands(types, at, at.A, at.B),
      ...operationIs("multiply"),
      ifEmpty(product, sum),
      ...canonicalCarrier(types, at),
    ],
  };
}
