// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8377) BigInt division, remainder and exponentiation (§6.1.6.2.3, .5, .6) over the canonical carrier, each a
 * function `(anyref a, anyref b, i32 flag) -> externref` the arithmetic row calls (`bigint-arithmetic-bodies.ts`,
 * whose operand slots and canonical result these share). The answer is null where the spec throws a RangeError: a
 * zero divisor, a negative exponent.
 */
import type { Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import {
  allocate,
  canonicalCarrier,
  limbOrZero,
  multiplyMagnitudes,
  operandMagnitudes,
  operandSlots,
  readOperands,
  trimLength,
  type Magnitude,
} from "./bigint-arithmetic-bodies.js";
import type { BigIntCarrierTypes } from "./bigint-carrier-body.js";
import { counterLoopInstrs, i32Const, ifEmpty, localGet, localSet, whileLoopInstrs } from "./emit-idioms.js";

type Definition = { readonly locals: LocalDef[]; readonly body: Instr[] };

const I32: ValType = { kind: "i32" };
const I64: ValType = { kind: "i64" };
const i64Const = (value: bigint): Instr => ({ op: "i64.const", value });
const FLAG = 2;
const NO_ANSWER: Instr[] = [{ op: "ref.null.extern" }, { op: "return" }];
/** The exponent past which a base other than 0, 1 and -1 has no result this runtime can hold. */
const MAX_EXPONENT = 1n << 24n;

/**
 * `a / b` (flag 0) or `a % b` (flag 1), truncating toward zero: binary long division of the magnitudes. The
 * remainder `R` takes each bit of `a` from the top; where it reaches `b`, `b` is taken off and the quotient gets the
 * bit. The quotient's sign is the signs' difference, the remainder's is the dividend's.
 */
export function buildBigIntQuotientDefinition(types: BigIntCarrierTypes): Definition {
  const limbs: ValType = { kind: "ref_null", typeIdx: types.limbs };
  const { at, locals } = operandSlots(types, {
    Q: { name: "q", type: limbs },
    R: { name: "r", type: limbs },
    BIT: { name: "bit", type: I32 },
    J: { name: "j", type: I32 },
    REACHED: { name: "reached", type: I32 },
    CARRY: { name: "carry", type: I64 },
  });
  const { a, b } = operandMagnitudes(at);
  const limb = (array: number, index: Instr[]): Instr[] => [
    localGet(array),
    ...index,
    { op: "array.get", typeIdx: types.limbs },
  ];
  const setLimb = (array: number, index: Instr[], value: Instr[]): Instr[] => [
    localGet(array),
    ...index,
    ...value,
    { op: "array.set", typeIdx: types.limbs },
  ];
  const word: Instr[] = [localGet(at.BIT), i32Const(5), { op: "i32.shr_u" }];
  const within: Instr[] = [localGet(at.BIT), i32Const(31), { op: "i32.and" }];
  const remainderLength: Instr[] = [localGet(at.LEN_B), i32Const(1), { op: "i32.add" }];
  /** `R = (R << 1) | bit BIT of a`. */
  const shiftIn: Instr[] = [
    ...limb(at.MAG_A, word),
    ...within,
    { op: "i32.shr_u" },
    i32Const(1),
    { op: "i32.and" },
    { op: "i64.extend_i32_u" },
    localSet(at.CARRY),
    i32Const(0),
    localSet(at.J),
    ...counterLoopInstrs({
      i: at.J,
      bound: remainderLength,
      body: [
        ...limb(at.R, [localGet(at.J)]),
        { op: "i64.extend_i32_u" },
        i64Const(1n),
        { op: "i64.shl" },
        localGet(at.CARRY),
        { op: "i64.or" },
        localSet(at.T),
        ...setLimb(at.R, [localGet(at.J)], [localGet(at.T), { op: "i32.wrap_i64" }]),
        localGet(at.T),
        i64Const(32n),
        { op: "i64.shr_u" },
        localSet(at.CARRY),
      ],
    }),
  ];
  /** `REACHED = R >= b`, from the top limb down to the first that differs. */
  const compare: Instr[] = [
    i32Const(1),
    localSet(at.REACHED),
    ...remainderLength,
    localSet(at.J),
    ...whileLoopInstrs([
      localGet(at.J),
      { op: "i32.eqz" },
      { op: "br_if", depth: 1 },
      localGet(at.J),
      i32Const(1),
      { op: "i32.sub" },
      localSet(at.J),
      ...limb(at.R, [localGet(at.J)]),
      { op: "i64.extend_i32_u" },
      localSet(at.T),
      localGet(at.T),
      ...limbOrZero(types, b, [localGet(at.J)]),
      { op: "i64.ne" },
      ifEmpty([
        localGet(at.T),
        ...limbOrZero(types, b, [localGet(at.J)]),
        { op: "i64.gt_u" },
        localSet(at.REACHED),
        { op: "br", depth: 2 },
      ]),
    ]),
  ];
  /** `R -= b`, and bit BIT of the quotient. */
  const take: Instr[] = [
    i64Const(0n),
    localSet(at.CARRY),
    i32Const(0),
    localSet(at.J),
    ...counterLoopInstrs({
      i: at.J,
      bound: remainderLength,
      body: [
        ...limb(at.R, [localGet(at.J)]),
        { op: "i64.extend_i32_u" },
        ...limbOrZero(types, b, [localGet(at.J)]),
        { op: "i64.sub" },
        localGet(at.CARRY),
        { op: "i64.sub" },
        localSet(at.T),
        ...setLimb(at.R, [localGet(at.J)], [localGet(at.T), { op: "i32.wrap_i64" }]),
        localGet(at.T),
        i64Const(63n),
        { op: "i64.shr_u" },
        localSet(at.CARRY),
      ],
    }),
    ...setLimb(at.Q, word, [...limb(at.Q, word), i32Const(1), ...within, { op: "i32.shl" }, { op: "i32.or" }]),
  ];
  const answer = (array: number, length: Instr[], negative: Instr[]): Instr[] => [
    localGet(array),
    localSet(at.OUT),
    ...length,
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
      ...remainderLength,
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
        ...shiftIn,
        ...compare,
        localGet(at.REACHED),
        ifEmpty(take),
      ]),
      localGet(FLAG),
      ifEmpty(
        answer(at.R, remainderLength, [localGet(at.NEG_A)]),
        answer(at.Q, [localGet(at.LEN_A)], [localGet(at.NEG_A), localGet(at.NEG_B), { op: "i32.xor" }]),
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
export function buildBigIntPowerDefinition(types: BigIntCarrierTypes): Definition {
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
