// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8377) BigInt division, remainder and exponentiation (§6.1.6.2.3, .5, .6) over the canonical carrier, each a
 * function `(anyref a, anyref b, i32 flag) -> externref` the arithmetic row calls (`bigint-arithmetic-bodies.ts`,
 * whose operand slots and canonical result these share). The answer is null where the spec throws a RangeError: a
 * zero divisor, a negative exponent.
 */
import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import {
  allocate,
  canonicalCarrier,
  compareLimbsBelow,
  I32,
  I64,
  KERNEL_FLAG,
  limbOrZero,
  multiplyMagnitudes,
  operandMagnitudes,
  operandSlots,
  readOperands,
  storeAndCarry,
  subtractInto,
  trimLength,
  type BigIntKernelDefinition,
  type Magnitude,
} from "./bigint-arithmetic-bodies.js";
import type { BigIntCarrierTypes } from "./bigint-carrier-body.js";
import { counterLoopInstrs, i32Const, i64Const, ifEmpty, localGet, localSet, whileLoopInstrs } from "./emit-idioms.js";

const NO_ANSWER: Instr[] = [{ op: "ref.null.extern" }, { op: "return" }];
/** The exponent past which a base other than 0, 1 and -1 has no result this runtime can hold. */
const MAX_EXPONENT = 1n << 24n;

const quotientSlots = (types: BigIntCarrierTypes) => {
  const limbs: ValType = { kind: "ref_null", typeIdx: types.limbs };
  return operandSlots(types, {
    Q: { name: "q", type: limbs },
    R: { name: "r", type: limbs },
    LEN_R: { name: "lenR", type: I32 },
    BIT: { name: "bit", type: I32 },
    I: { name: "i", type: I32 },
    ORDER: { name: "order", type: I32 },
    CARRY: { name: "carry", type: I64 },
  });
};

/**
 * The long division's step at bit `BIT` of `a`: `R = (R << 1) | that bit`, and where `R` reaches `b`, `b` is taken
 * off it and the quotient gets the bit. `R` is one limb longer than `b`, which holds it before the subtraction.
 */
function divisionStep(types: BigIntCarrierTypes, at: ReturnType<typeof quotientSlots>["at"]): Instr[] {
  const b = operandMagnitudes(at).b;
  const r: Magnitude = { limbs: at.R, length: at.LEN_R };
  const word: Instr[] = [localGet(at.BIT), i32Const(5), { op: "i32.shr_u" }];
  const within: Instr[] = [localGet(at.BIT), i32Const(31), { op: "i32.and" }];
  const limb = (array: number): Instr[] => [localGet(array), ...word, { op: "array.get", typeIdx: types.limbs }];
  return [
    ...limb(at.MAG_A),
    ...within,
    { op: "i32.shr_u" },
    i32Const(1),
    { op: "i32.and" },
    { op: "i64.extend_i32_u" },
    localSet(at.CARRY),
    i32Const(0),
    localSet(at.I),
    ...counterLoopInstrs({
      i: at.I,
      bound: [localGet(at.LEN_R)],
      body: [
        ...limbOrZero(types, r, [localGet(at.I)]),
        i64Const(1n),
        { op: "i64.shl" },
        localGet(at.CARRY),
        { op: "i64.or" },
        localSet(at.T),
        ...storeAndCarry(types, at, at.R, [localGet(at.I)]),
      ],
    }),
    ...compareLimbsBelow(types, [localGet(at.LEN_R)], r, b, at.I, at.ORDER),
    localGet(at.ORDER),
    i32Const(0),
    { op: "i32.ge_s" },
    ifEmpty([
      ...subtractInto(types, at, at.R, [localGet(at.LEN_R)], r, b),
      localGet(at.Q),
      ...word,
      ...limb(at.Q),
      i32Const(1),
      ...within,
      { op: "i32.shl" },
      { op: "i32.or" },
      { op: "array.set", typeIdx: types.limbs },
    ]),
  ];
}

/**
 * `a / b` (flag 0) or `a % b` (flag 1), truncating toward zero: binary long division of the magnitudes, a
 * {@link divisionStep} for each bit of `a` from the top. The quotient's sign is the signs' difference, the
 * remainder's is the dividend's.
 */
export function buildBigIntQuotientDefinition(types: BigIntCarrierTypes): BigIntKernelDefinition {
  const { at, locals } = quotientSlots(types);
  const answer = (array: number, length: number, negative: Instr[]): Instr[] => [
    localGet(array),
    localSet(at.OUT),
    localGet(length),
    localSet(at.N),
    ...negative,
    localSet(at.NEG),
  ];
  return {
    locals,
    body: [
      ...readOperands(types, at, 0, 1),
      localGet(at.LEN_B),
      { op: "i32.eqz" },
      ifEmpty(NO_ANSWER),
      localGet(at.LEN_A),
      { op: "array.new_default", typeIdx: types.limbs },
      localSet(at.Q),
      localGet(at.LEN_B),
      i32Const(1),
      { op: "i32.add" },
      localSet(at.LEN_R),
      localGet(at.LEN_R),
      { op: "array.new_default", typeIdx: types.limbs },
      localSet(at.R),
      localGet(at.LEN_A),
      i32Const(5),
      { op: "i32.shl" },
      localSet(at.BIT),
      ...whileLoopInstrs([
        localGet(at.BIT),
        { op: "i32.eqz" },
        { op: "br_if", depth: 1 },
        localGet(at.BIT),
        i32Const(1),
        { op: "i32.sub" },
        localSet(at.BIT),
        ...divisionStep(types, at),
      ]),
      localGet(KERNEL_FLAG),
      ifEmpty(
        answer(at.R, at.LEN_R, [localGet(at.NEG_A)]),
        answer(at.Q, at.LEN_A, [localGet(at.NEG_A), localGet(at.NEG_B), { op: "i32.xor" }]),
      ),
      ...canonicalCarrier(types, at),
    ],
  };
}

/**
 * `a ** b` by squaring: the result takes the base's current power for each set bit of the exponent. A base of 0, 1
 * or -1 has a result at any exponent, which then counts only by its parity; any other base past
 * {@link MAX_EXPONENT} traps, as no memory holds the result.
 */
export function buildBigIntPowerDefinition(types: BigIntCarrierTypes): BigIntKernelDefinition {
  const limbs: ValType = { kind: "ref_null", typeIdx: types.limbs };
  const { at, locals } = operandSlots(types, {
    X: { name: "x", type: limbs },
    LEN_X: { name: "lenX", type: I32 },
    R: { name: "r", type: limbs },
    LEN_R: { name: "lenR", type: I32 },
    EXPONENT: { name: "exponent", type: I64 },
    ODD: { name: "odd", type: I32 },
    I: { name: "i", type: I32 },
    J: { name: "j", type: I32 },
    CARRY: { name: "carry", type: I64 },
  });
  const { a, b } = operandMagnitudes(at);
  const x: Magnitude = { limbs: at.X, length: at.LEN_X };
  const r: Magnitude = { limbs: at.R, length: at.LEN_R };
  /** `target = p * q`, trimmed. */
  const product = (target: Magnitude, p: Magnitude, q: Magnitude): Instr[] => [
    ...multiplyMagnitudes(types, at, p, q),
    ...trimLength(types, at.OUT, at.N),
    localGet(at.OUT),
    localSet(target.limbs),
    localGet(at.N),
    localSet(target.length),
  ];
  const baseIsUnit: Instr[] = [
    localGet(at.LEN_A),
    i32Const(1),
    { op: "i32.le_u" },
    ...limbOrZero(types, a, [i32Const(0)]),
    i64Const(1n),
    { op: "i64.le_u" },
    { op: "i32.and" },
  ];
  const exponentIsHuge: Instr[] = [
    localGet(at.LEN_B),
    i32Const(2),
    { op: "i32.gt_u" },
    localGet(at.EXPONENT),
    i64Const(MAX_EXPONENT),
    { op: "i64.gt_u" },
    { op: "i32.or" },
  ];
  return {
    locals,
    body: [
      ...readOperands(types, at, 0, 1),
      localGet(at.NEG_B),
      ifEmpty(NO_ANSWER),
      ...limbOrZero(types, b, [i32Const(0)]),
      ...limbOrZero(types, b, [i32Const(1)]),
      i64Const(32n),
      { op: "i64.shl" },
      { op: "i64.or" },
      localSet(at.EXPONENT),
      localGet(at.EXPONENT),
      { op: "i32.wrap_i64" },
      i32Const(1),
      { op: "i32.and" },
      localSet(at.ODD),
      ...exponentIsHuge,
      ifEmpty([
        ...baseIsUnit,
        ifEmpty(
          // Only the exponent's parity counts for a unit base, and that it is not zero.
          [localGet(at.ODD), { op: "i64.extend_i32_u" }, i64Const(2n), { op: "i64.or" }, localSet(at.EXPONENT)],
          [{ op: "unreachable" }],
        ),
      ]),
      ...allocate(types, at, [i32Const(1)]),
      localGet(at.OUT),
      i32Const(0),
      i32Const(1),
      { op: "array.set", typeIdx: types.limbs },
      localGet(at.OUT),
      localSet(at.R),
      i32Const(1),
      localSet(at.LEN_R),
      localGet(at.MAG_A),
      localSet(at.X),
      localGet(at.LEN_A),
      localSet(at.LEN_X),
      ...whileLoopInstrs([
        localGet(at.EXPONENT),
        { op: "i64.eqz" },
        { op: "br_if", depth: 1 },
        localGet(at.EXPONENT),
        { op: "i32.wrap_i64" },
        i32Const(1),
        { op: "i32.and" },
        ifEmpty(product(r, r, x)),
        localGet(at.EXPONENT),
        i64Const(1n),
        { op: "i64.shr_u" },
        localSet(at.EXPONENT),
        localGet(at.EXPONENT),
        { op: "i64.eqz" },
        { op: "i32.eqz" },
        ifEmpty(product(x, x, x)),
      ]),
      localGet(at.R),
      localSet(at.OUT),
      localGet(at.LEN_R),
      localSet(at.N),
      localGet(at.NEG_A),
      localGet(at.ODD),
      { op: "i32.and" },
      localSet(at.NEG),
      ...canonicalCarrier(types, at),
    ],
  };
}
