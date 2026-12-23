// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8359) §21.3.2.34 Math.sumPrecise: the exactly rounded sum of the Numbers one call is given, as a state the caller
 * feeds a value at a time (`add`) and reads once (`result`). The bodies know only Numbers: the iteration and the
 * Number test are the caller's.
 *
 * The finite values are kept as Shewchuk's expansion: partials of increasing magnitude that do not overlap, whose
 * exact sum is the sum so far. Each new value is passed through them by an error-free two-sum, so no bit is lost. A
 * two-sum that overflows is redone 2^1024 lower and counted (`OVERFLOW`, in units of 2^1024), so a sum whose prefix
 * leaves the finite range and returns is still exact. `result` adds the partials from the largest down and rounds
 * once, to nearest, ties to even.
 *
 * The state is a box around one array of f64: three header slots, then the partials. The box is what the caller
 * holds, because the array is replaced when it is full: values whose exponents rise by two each keep one partial
 * each (a tie bit is lost at every step), so only the count of finite doubles' bit positions bounds the partials.
 */
import type { LocalDef, TypeHandle, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { TypeDef } from "../../../wasm/model/module-records.js";
import {
  f64Const as f64,
  i32Const as i32,
  ifEmpty,
  localGet as get,
  localSet as set,
  whileLoopInstrs,
} from "./emit-idioms.js";

type Definition = { readonly locals: LocalDef[]; readonly body: NeutralInstr[] };

/** The state's header slots: the count of partials, the overflow count and {@link SUM}. */
const COUNT = 0;
const OVERFLOW = 1;
const STATE = 2;
const PARTIALS = 3;
/** A new state's array: room for the partials of ordinary sums, which are a few. */
const INITIAL_LENGTH = PARTIALS + 13;

/** The state's two types: the array of header and partials, and the box the caller holds. */
export interface SumPreciseTypes {
  readonly partials: TypeHandle;
  readonly box: TypeHandle;
}

/**
 * What the values so far decide (§21.3.2.34 step 3's `state`, in the order a later value can raise it): nothing but
 * `-0`, a finite sum, an infinity, NaN. A new state starts at `minusZero`, the array's default 0.
 */
const SUM = { minusZero: 0, finite: 1, plusInfinity: 2, minusInfinity: 3, notANumber: 4 } as const;

const TWO_1023 = 2 ** 1023;
/** Half the gap between the largest finite double and 2^1024: the tie `result` breaks by the next partial's sign. */
const HALF_MAX_ULP = 2 ** 970;

const F64: ValType = { kind: "f64" };
/** `copysign(magnitude, sign)`, the stack's `sign` being the instructions `sign`. */
const signed = (magnitude: number, sign: NeutralInstr[]): NeutralInstr[] => [
  f64(magnitude),
  ...sign,
  { op: "f64.copysign" },
];
const sameSign = (a: NeutralInstr[], b: NeutralInstr[]): NeutralInstr[] => [
  ...signed(1, a),
  ...signed(1, b),
  { op: "f64.eq" },
];
const isInfinite = (value: NeutralInstr[]): NeutralInstr[] => [
  ...value,
  { op: "f64.abs" },
  f64(Infinity),
  { op: "f64.eq" },
];

/** The reads and writes of a state held in local `state`, and of its partial at the i32 local `index`. */
function stateAccess({ partials: type, box }: SumPreciseTypes, state: number) {
  const slot = (index: NeutralInstr[]) => [get(state), ...index];
  const partialIndex = (index: number): NeutralInstr[] => [get(index), i32(PARTIALS), { op: "i32.add" }];
  const read = (index: NeutralInstr[]): NeutralInstr[] => [...slot(index), { op: "sequence.get", type: type }];
  const write = (index: NeutralInstr[], value: NeutralInstr[]): NeutralInstr[] => [
    ...slot(index),
    ...value,
    { op: "sequence.set", type: type },
  ];
  return {
    /** The state param 0 (an externref) into its local. */
    box: [get(0), { op: "value.to_object" }, { op: "object.as", type: box }] as NeutralInstr[],
    open: [
      get(0),
      { op: "value.to_object" },
      { op: "object.as", type: box },
      { op: "record.get", type: box, field: 0 },
      set(state),
    ] as NeutralInstr[],
    header: (index: number) => read([i32(index)]),
    setHeader: (index: number, value: NeutralInstr[]) => write([i32(index)], value),
    partial: (index: number) => read(partialIndex(index)),
    setPartial: (index: number, value: NeutralInstr[]) => write(partialIndex(index), value),
  };
}

/** `() -> externref`: a new state, which holds no value. */
export function buildSumPreciseNewDefinition({ partials, box }: SumPreciseTypes): Definition {
  return {
    locals: [],
    body: [
      i32(INITIAL_LENGTH),
      { op: "sequence.new_default", type: partials },
      { op: "record.new", type: box },
      { op: "value.from_object" },
    ],
  };
}

/** `(x, y) -> (hi, lo)` into the locals: `hi` the rounded `x + y`, `lo` its exact error, where `|x| >= |y|`. */
const twoSum = (x: number, y: number, hi: number, lo: number): NeutralInstr[] => [
  get(x),
  get(y),
  { op: "f64.add" },
  set(hi),
  get(y),
  get(hi),
  get(x),
  { op: "f64.sub" },
  { op: "f64.sub" },
  set(lo),
];

/** `(externref, f64) -> ()`: the state param 0 with the Number param 1 added. */
export function buildSumPreciseAddDefinition(types: SumPreciseTypes): Definition {
  const [X, STATE_REF, COUNT_LOCAL, READ, WRITE, Y, HI, LO, SWAP, GROWN] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const type = types.partials;
  const s = stateAccess(types, STATE_REF);
  const length: NeutralInstr[] = [get(STATE_REF), { op: "sequence.length" }];
  /** A pass keeps at most every partial and the value: a full array gives way to one twice as long. */
  const grown: NeutralInstr[] = [
    get(COUNT_LOCAL),
    i32(PARTIALS),
    { op: "i32.add" },
    ...length,
    { op: "i32.ge_s" },
    ifEmpty([
      ...length,
      i32(2),
      { op: "i32.mul" },
      { op: "sequence.new_default", type: type },
      set(GROWN),
      get(GROWN),
      i32(0),
      get(STATE_REF),
      i32(0),
      ...length,
      { op: "sequence.copy", to: type, from: type },
      ...s.box,
      get(GROWN),
      { op: "object.non_null" },
      { op: "record.set", type: types.box, field: 0 },
      get(GROWN),
      set(STATE_REF),
    ]),
  ];
  const decide = (state: number): NeutralInstr[] => [...s.setHeader(STATE, [f64(state)]), { op: "return" }];
  const stateIs = (state: number): NeutralInstr[] => [...s.header(STATE), f64(state), { op: "f64.eq" }];
  /** An infinity of one sign decides the sum, unless the other sign was seen: then it is NaN. */
  const infinity = (value: number, own: number, other: number): NeutralInstr[] => [
    get(X),
    f64(value),
    { op: "f64.eq" },
    ifEmpty([...stateIs(other), ifEmpty(decide(SUM.notANumber)), ...decide(own)]),
  ];
  /** The larger magnitude of `x` and `y` into `x`: two-sum's precondition. */
  const order: NeutralInstr[] = [
    get(X),
    { op: "f64.abs" },
    get(Y),
    { op: "f64.abs" },
    { op: "f64.lt" },
    ifEmpty([get(X), set(SWAP), get(Y), set(X), get(SWAP), set(Y)]),
  ];
  const lowerByTwo1023: NeutralInstr[] = [...signed(TWO_1023, [get(HI)]), { op: "f64.sub" }];
  return {
    locals: [
      { name: "state", type: { kind: "ref_null", typeIdx: type } },
      { name: "count", type: { kind: "i32" } },
      { name: "read", type: { kind: "i32" } },
      { name: "write", type: { kind: "i32" } },
      { name: "y", type: F64 },
      { name: "hi", type: F64 },
      { name: "lo", type: F64 },
      { name: "swap", type: F64 },
      { name: "grown", type: { kind: "ref_null", typeIdx: type } },
    ],
    body: [
      ...s.open,
      ...stateIs(SUM.notANumber),
      ifEmpty([{ op: "return" }]),
      get(X),
      get(X),
      { op: "f64.ne" },
      ifEmpty(decide(SUM.notANumber)),
      ...infinity(Infinity, SUM.plusInfinity, SUM.minusInfinity),
      ...infinity(-Infinity, SUM.minusInfinity, SUM.plusInfinity),
      ...s.header(STATE),
      f64(SUM.finite),
      { op: "f64.gt" },
      ifEmpty([{ op: "return" }]),
      // A zero adds nothing; `+0` alone makes the sum of zeros `+0`.
      get(X),
      f64(0),
      { op: "f64.eq" },
      ifEmpty([...signed(1, [get(X)]), f64(0), { op: "f64.gt" }, ifEmpty(decide(SUM.finite)), { op: "return" }]),
      ...s.setHeader(STATE, [f64(SUM.finite)]),
      ...s.header(COUNT),
      { op: "i32.trunc_sat_f64_s" },
      set(COUNT_LOCAL),
      ...grown,
      ...whileLoopInstrs([
        get(READ),
        get(COUNT_LOCAL),
        { op: "i32.ge_s" },
        { op: "br_if", depth: 1 },
        ...s.partial(READ),
        set(Y),
        ...order,
        ...twoSum(X, Y, HI, LO),
        ...isInfinite([get(HI)]),
        ifEmpty([
          ...s.setHeader(OVERFLOW, [...s.header(OVERFLOW), ...signed(1, [get(HI)]), { op: "f64.add" }]),
          // 2^1024 lower, in two exact steps.
          get(X),
          ...lowerByTwo1023,
          ...lowerByTwo1023,
          set(X),
          ...order,
          ...twoSum(X, Y, HI, LO),
        ]),
        get(LO),
        f64(0),
        { op: "f64.ne" },
        ifEmpty([...s.setPartial(WRITE, [get(LO)]), get(WRITE), i32(1), { op: "i32.add" }, set(WRITE)]),
        get(HI),
        set(X),
        get(READ),
        i32(1),
        { op: "i32.add" },
        set(READ),
      ]),
      get(X),
      f64(0),
      { op: "f64.ne" },
      ifEmpty([...s.setPartial(WRITE, [get(X)]), get(WRITE), i32(1), { op: "i32.add" }, set(WRITE)]),
      ...s.setHeader(COUNT, [get(WRITE), { op: "f64.convert_i32_s" }]),
    ],
  };
}

/** `(externref) -> f64`: the sum of the values the state param 0 was given. */
export function buildSumPreciseResultDefinition(types: SumPreciseTypes): Definition {
  const type = types.partials;
  const [STATE_REF, TOP, HI, LO, X, Y, OVER] = [1, 2, 3, 4, 5, 6, 7];
  const s = stateAccess(types, STATE_REF);
  const answer = (state: number, value: number): NeutralInstr[] => [
    ...s.header(STATE),
    f64(state),
    { op: "f64.eq" },
    ifEmpty([f64(value), { op: "return" }]),
  ];
  const overflow = [get(OVER)];
  const has = [get(TOP), i32(0), { op: "i32.ge_s" }] as NeutralInstr[];
  const lower: NeutralInstr[] = [get(TOP), i32(1), { op: "i32.sub" }, set(TOP)];
  const toward = (magnitude: number): NeutralInstr[] => [...signed(magnitude, overflow), { op: "return" }];
  return {
    locals: [
      { name: "state", type: { kind: "ref_null", typeIdx: type } },
      { name: "top", type: { kind: "i32" } },
      { name: "hi", type: F64 },
      { name: "lo", type: F64 },
      { name: "x", type: F64 },
      { name: "y", type: F64 },
      { name: "overflow", type: F64 },
    ],
    body: [
      ...s.open,
      ...answer(SUM.notANumber, NaN),
      ...answer(SUM.plusInfinity, Infinity),
      ...answer(SUM.minusInfinity, -Infinity),
      ...answer(SUM.minusZero, -0),
      ...s.header(COUNT),
      { op: "i32.trunc_sat_f64_s" },
      i32(1),
      { op: "i32.sub" },
      set(TOP),
      ...s.header(OVERFLOW),
      set(OVER),
      get(OVER),
      f64(0),
      { op: "f64.ne" },
      ifEmpty([
        // The largest partial, halved, against the overflow, halved: their sum is finite.
        ...has,
        ifEmpty([...s.partial(TOP), set(Y)]),
        ...lower,
        get(OVER),
        { op: "f64.abs" },
        f64(1),
        { op: "f64.gt" },
        get(Y),
        f64(0),
        { op: "f64.ne" },
        ...sameSign([get(Y)], overflow),
        { op: "i32.and" },
        { op: "i32.or" },
        ifEmpty(toward(Infinity)),
        get(OVER),
        f64(TWO_1023),
        { op: "f64.mul" },
        set(X),
        get(Y),
        f64(0.5),
        { op: "f64.mul" },
        set(Y),
        ...twoSum(X, Y, HI, LO),
        get(LO),
        f64(2),
        { op: "f64.mul" },
        set(LO),
        ...isInfinite([get(HI), f64(2), { op: "f64.mul" }]),
        ifEmpty([
          // Exactly half way between the largest finite double and 2^1024: the rest of the sum decides.
          get(HI),
          ...signed(TWO_1023, overflow),
          { op: "f64.eq" },
          get(LO),
          ...signed(HALF_MAX_ULP, overflow),
          { op: "f64.neg" },
          { op: "f64.eq" },
          { op: "i32.and" },
          ...has,
          { op: "i32.and" },
          ifEmpty([...sameSign(s.partial(TOP), overflow), { op: "i32.eqz" }, ifEmpty(toward(Number.MAX_VALUE))]),
          ...toward(Infinity),
        ]),
        get(LO),
        f64(0),
        { op: "f64.ne" },
        ifEmpty([get(TOP), i32(1), { op: "i32.add" }, set(TOP), ...s.setPartial(TOP, [get(LO)]), f64(0), set(LO)]),
        get(HI),
        f64(2),
        { op: "f64.mul" },
        set(HI),
      ]),
      ...whileLoopInstrs([
        ...has,
        { op: "i32.eqz" },
        { op: "br_if", depth: 1 },
        get(HI),
        set(X),
        ...s.partial(TOP),
        set(Y),
        ...lower,
        ...twoSum(X, Y, HI, LO),
        get(LO),
        f64(0),
        { op: "f64.ne" },
        { op: "br_if", depth: 1 },
      ]),
      // A half-way `hi` whose error and the next partial point the same way rounds away from `hi`.
      ...has,
      ifEmpty([
        ...sameSign([get(LO)], s.partial(TOP)),
        ifEmpty([
          get(LO),
          f64(2),
          { op: "f64.mul" },
          set(Y),
          get(HI),
          get(Y),
          { op: "f64.add" },
          set(X),
          get(Y),
          get(X),
          get(HI),
          { op: "f64.sub" },
          { op: "f64.eq" },
          ifEmpty([get(X), set(HI)]),
        ]),
      ]),
      get(HI),
    ],
  };
}

/** The array of a state's header and partials. */
export const createSumPrecisePartialsType = (): TypeDef => ({
  kind: "array",
  name: "__sum_precise_partials",
  element: F64,
  mutable: true,
});

/** The box a caller holds: its array, which `add` replaces when it is full. */
export const createSumPreciseStateType = (partials: TypeHandle): TypeDef => ({
  kind: "struct",
  name: "__sum_precise_state",
  fields: [{ name: "partials", type: { kind: "ref", typeIdx: partials }, mutable: true }],
});
