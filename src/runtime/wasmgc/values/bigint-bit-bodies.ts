// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8377) The BigInt shifts and bitwise operators (§6.1.6.2.9–.10, .18–.20) over the canonical carrier, each a
 * function `(anyref a, anyref b, i32 flag) -> externref` the arithmetic row calls (`bigint-arithmetic-bodies.ts`,
 * whose operand slots and canonical result these share). A BigInt's bits are those of its two's complement at
 * unbounded width; the carrier holds sign and magnitude, so each body converts limb by limb.
 */
import type { Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import {
  allocate,
  canonicalCarrier,
  limbOrZero,
  operandMagnitudes,
  operandSlots,
  readOperands,
} from "./bigint-arithmetic-bodies.js";
import type { BigIntCarrierTypes } from "./bigint-carrier-body.js";
import { counterLoopInstrs, i32Const, ifEmpty, localGet, localSet } from "./emit-idioms.js";

type Definition = { readonly locals: LocalDef[]; readonly body: Instr[] };

const I32: ValType = { kind: "i32" };
const I64: ValType = { kind: "i64" };
const i64Const = (value: bigint): Instr => ({ op: "i64.const", value });
const FLAG = 2;
const LIMB_MASK = i64Const(0xffff_ffffn);
/** The left-shift count past which a value other than zero has no result this runtime can hold. */
const MAX_SHIFT = 1 << 24;

/**
 * `a << b` (flag 0) or `a >> b` (flag 1); a negative count shifts the other way. A right shift rounds toward
 * negative infinity: a negative value that loses a set bit gains one in magnitude. A left shift past
 * {@link MAX_SHIFT} traps, as no memory holds the result.
 */
export function buildBigIntShiftDefinition(types: BigIntCarrierTypes): Definition {
  const { at, locals } = operandSlots(types, {
    RIGHT: { name: "right", type: I32 },
    WORDS: { name: "words", type: I32 },
    BITS: { name: "bits", type: I32 },
    I: { name: "i", type: I32 },
    LOST: { name: "lost", type: I32 },
    CARRY: { name: "carry", type: I64 },
  });
  const { a, b } = operandMagnitudes(at);
  const store = (index: Instr[], value: Instr[]): Instr[] => [
    localGet(at.OUT),
    ...index,
    ...value,
    { op: "i32.wrap_i64" },
    { op: "array.set", typeIdx: types.limbs },
  ];
  const bits: Instr[] = [localGet(at.BITS), { op: "i64.extend_i32_u" }];
  const shifted = (offset: number): Instr[] => [
    localGet(at.I),
    localGet(at.WORDS),
    i32Const(offset),
    { op: "i32.add" },
    { op: "i32.add" },
  ];
  const left: Instr[] = [
    localGet(at.LEN_B),
    i32Const(1),
    { op: "i32.gt_u" },
    ...limbOrZero(types, b, [i32Const(0)]),
    i64Const(BigInt(MAX_SHIFT)),
    { op: "i64.gt_u" },
    { op: "i32.or" },
    localGet(at.LEN_A),
    i32Const(0),
    { op: "i32.ne" },
    { op: "i32.and" },
    ifEmpty([{ op: "unreachable" }]),
    ...allocate(types, at, [localGet(at.LEN_A), localGet(at.WORDS), { op: "i32.add" }, i32Const(1), { op: "i32.add" }]),
    i64Const(0n),
    localSet(at.CARRY),
    i32Const(0),
    localSet(at.I),
    ...counterLoopInstrs({
      i: at.I,
      bound: [localGet(at.LEN_A)],
      body: [
        ...limbOrZero(types, a, [localGet(at.I)]),
        ...bits,
        { op: "i64.shl" },
        localGet(at.CARRY),
        { op: "i64.or" },
        localSet(at.T),
        ...store(shifted(0), [localGet(at.T)]),
        localGet(at.T),
        i64Const(32n),
        { op: "i64.shr_u" },
        localSet(at.CARRY),
      ],
    }),
    ...store([localGet(at.LEN_A), localGet(at.WORDS), { op: "i32.add" }], [localGet(at.CARRY)]),
  ];
  /** Whether a limb below the cut, or a bit below it in the cut's limb, is set. */
  const lostBits: Instr[] = [
    i32Const(0),
    localSet(at.I),
    ...counterLoopInstrs({
      i: at.I,
      bound: [localGet(at.WORDS)],
      body: [
        ...limbOrZero(types, a, [localGet(at.I)]),
        i64Const(0n),
        { op: "i64.ne" },
        ifEmpty([i32Const(1), localSet(at.LOST)]),
      ],
    }),
    ...limbOrZero(types, a, [localGet(at.WORDS)]),
    i64Const(1n),
    ...bits,
    { op: "i64.shl" },
    i64Const(1n),
    { op: "i64.sub" },
    { op: "i64.and" },
    i64Const(0n),
    { op: "i64.ne" },
    ifEmpty([i32Const(1), localSet(at.LOST)]),
  ];
  // `OUT` keeps one limb above the shifted magnitude for the rounding's carry.
  const right: Instr[] = [
    localGet(at.LEN_B),
    i32Const(1),
    { op: "i32.gt_u" },
    localGet(at.WORDS),
    localGet(at.LEN_A),
    { op: "i32.ge_u" },
    { op: "i32.or" },
    ifEmpty(
      [...allocate(types, at, [i32Const(1)]), localGet(at.LEN_A), i32Const(0), { op: "i32.ne" }, localSet(at.LOST)],
      [
        ...lostBits,
        ...allocate(types, at, [
          localGet(at.LEN_A),
          localGet(at.WORDS),
          { op: "i32.sub" },
          i32Const(1),
          { op: "i32.add" },
        ]),
        i32Const(0),
        localSet(at.I),
        ...counterLoopInstrs({
          i: at.I,
          bound: [localGet(at.N)],
          body: store(
            [localGet(at.I)],
            [
              ...limbOrZero(types, a, shifted(0)),
              ...limbOrZero(types, a, shifted(1)),
              i64Const(32n),
              { op: "i64.shl" },
              { op: "i64.or" },
              ...bits,
              { op: "i64.shr_u" },
            ],
          ),
        }),
      ],
    ),
    localGet(at.NEG_A),
    localGet(at.LOST),
    { op: "i32.and" },
    { op: "i64.extend_i32_u" },
    localSet(at.CARRY),
    i32Const(0),
    localSet(at.I),
    ...counterLoopInstrs({
      i: at.I,
      bound: [localGet(at.N)],
      body: [
        localGet(at.OUT),
        localGet(at.I),
        { op: "array.get", typeIdx: types.limbs },
        { op: "i64.extend_i32_u" },
        localGet(at.CARRY),
        { op: "i64.add" },
        localSet(at.T),
        ...store([localGet(at.I)], [localGet(at.T)]),
        localGet(at.T),
        i64Const(32n),
        { op: "i64.shr_u" },
        localSet(at.CARRY),
      ],
    }),
  ];
  return {
    locals,
    body: [
      ...readOperands(types, at, 0, 1),
      localGet(FLAG),
      localGet(at.NEG_B),
      { op: "i32.xor" },
      localSet(at.RIGHT),
      ...limbOrZero(types, b, [i32Const(0)]),
      { op: "i32.wrap_i64" },
      localSet(at.BITS),
      localGet(at.BITS),
      i32Const(5),
      { op: "i32.shr_u" },
      localSet(at.WORDS),
      localGet(at.BITS),
      i32Const(31),
      { op: "i32.and" },
      localSet(at.BITS),
      localGet(at.RIGHT),
      ifEmpty(right, left),
      localGet(at.NEG_A),
      localSet(at.NEG),
      ...canonicalCarrier(types, at),
    ],
  };
}

/**
 * `a & b` (flag 0), `a | b` (flag 1) or `a ^ b` (flag 2). A negative operand's limb is the complement of its
 * magnitude less one; the result is negative where the operator of the two signs says so, and its magnitude is then
 * the complement of its limbs plus one. One limb above the longer operand holds every sign.
 */
export function buildBigIntBitwiseDefinition(types: BigIntCarrierTypes): Definition {
  const { at, locals } = operandSlots(types, {
    I: { name: "i", type: I32 },
    BORROW_A: { name: "borrowA", type: I64 },
    BORROW_B: { name: "borrowB", type: I64 },
    CARRY: { name: "carry", type: I64 },
    LIMB_A: { name: "limbA", type: I64 },
    LIMB_B: { name: "limbB", type: I64 },
  });
  const { a, b } = operandMagnitudes(at);
  /** The operator by the flag, over the two `type` values on the stack. */
  const operator = (type: "i32" | "i64", left: Instr[], right: Instr[]): Instr[] => {
    const apply = (op: "and" | "or" | "xor"): Instr[] => [...left, ...right, { op: `${type}.${op}` }];
    const blockType = { kind: "val", type: { kind: type } } as const;
    return [
      localGet(FLAG),
      { op: "i32.eqz" },
      {
        op: "if",
        blockType,
        then: apply("and"),
        else: [
          localGet(FLAG),
          i32Const(1),
          { op: "i32.eq" },
          { op: "if", blockType, then: apply("or"), else: apply("xor") },
        ],
      },
    ];
  };
  const complement: Instr[] = [i64Const(-1n), { op: "i64.xor" }, LIMB_MASK, { op: "i64.and" }];
  /** Limb I of the operand's two's complement into `limb`, carrying the borrow of `magnitude - 1`. */
  const twosComplementLimb = (magnitude: typeof a, negative: number, borrow: number, limb: number): Instr[] => [
    ...limbOrZero(types, magnitude, [localGet(at.I)]),
    localGet(borrow),
    { op: "i64.sub" },
    localSet(limb),
    localGet(limb),
    i64Const(63n),
    { op: "i64.shr_u" },
    localSet(borrow),
    localGet(limb),
    LIMB_MASK,
    { op: "i64.and" },
    localSet(limb),
    localGet(negative),
    ifEmpty([localGet(limb), ...complement, localSet(limb)]),
  ];
  return {
    locals,
    body: [
      ...readOperands(types, at, 0, 1),
      ...allocate(types, at, [
        localGet(at.LEN_A),
        localGet(at.LEN_B),
        localGet(at.LEN_A),
        localGet(at.LEN_B),
        { op: "i32.gt_u" },
        { op: "select" },
        i32Const(1),
        { op: "i32.add" },
      ]),
      ...operator("i32", [localGet(at.NEG_A)], [localGet(at.NEG_B)]),
      localSet(at.NEG),
      localGet(at.NEG_A),
      { op: "i64.extend_i32_u" },
      localSet(at.BORROW_A),
      localGet(at.NEG_B),
      { op: "i64.extend_i32_u" },
      localSet(at.BORROW_B),
      localGet(at.NEG),
      { op: "i64.extend_i32_u" },
      localSet(at.CARRY),
      i32Const(0),
      localSet(at.I),
      ...counterLoopInstrs({
        i: at.I,
        bound: [localGet(at.N)],
        body: [
          ...twosComplementLimb(a, at.NEG_A, at.BORROW_A, at.LIMB_A),
          ...twosComplementLimb(b, at.NEG_B, at.BORROW_B, at.LIMB_B),
          ...operator("i64", [localGet(at.LIMB_A)], [localGet(at.LIMB_B)]),
          localSet(at.T),
          localGet(at.NEG),
          ifEmpty([
            localGet(at.T),
            ...complement,
            localGet(at.CARRY),
            { op: "i64.add" },
            localSet(at.T),
            localGet(at.T),
            i64Const(32n),
            { op: "i64.shr_u" },
            localSet(at.CARRY),
          ]),
          localGet(at.OUT),
          localGet(at.I),
          localGet(at.T),
          { op: "i32.wrap_i64" },
          { op: "array.set", typeIdx: types.limbs },
        ],
      }),
      ...canonicalCarrier(types, at),
    ],
  };
}
