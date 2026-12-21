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
 * The state is one array of f64: three header slots, then the partials. Two partials that do not overlap are at
 * least 53 binary places apart, so the 2098 places of the finite doubles hold at most 41 of them.
 */
import type { Instr, LocalDef, TypeHandle, ValType } from "../../../wasm/model/instructions.js";
import type { TypeDef } from "../../../wasm/model/module-records.js";

type Definition = { readonly locals: LocalDef[]; readonly body: Instr[] };

/** The state's header slots: the count of partials, the overflow count and {@link SUM}. */
const COUNT = 0;
const OVERFLOW = 1;
const STATE = 2;
const PARTIALS = 3;
export const SUM_PRECISE_STATE_LENGTH = PARTIALS + 45;

/**
 * What the values so far decide (§21.3.2.34 step 3's `state`, in the order a later value can raise it): nothing but
 * `-0`, a finite sum, an infinity, NaN. A new state starts at `minusZero`, the array's default 0.
 */
const SUM = { minusZero: 0, finite: 1, plusInfinity: 2, minusInfinity: 3, notANumber: 4 } as const;

const TWO_1023 = 2 ** 1023;
/** Half the gap between the largest finite double and 2^1024: the tie `result` breaks by the next partial's sign. */
const HALF_MAX_ULP = 2 ** 970;

const F64: ValType = { kind: "f64" };
const EMPTY = { kind: "empty" } as const;
const get = (index: number): Instr => ({ op: "local.get", index });
const set = (index: number): Instr => ({ op: "local.set", index });
const f64 = (value: number): Instr => ({ op: "f64.const", value });
const i32 = (value: number): Instr => ({ op: "i32.const", value });
const when = (then: Instr[], otherwise?: Instr[]): Instr => ({
  op: "if",
  blockType: EMPTY,
  then,
  ...(otherwise ? { else: otherwise } : {}),
});
/** `copysign(magnitude, sign)`, the stack's `sign` being the instructions `sign`. */
const signed = (magnitude: number, sign: Instr[]): Instr[] => [f64(magnitude), ...sign, { op: "f64.copysign" }];
const sameSign = (a: Instr[], b: Instr[]): Instr[] => [...signed(1, a), ...signed(1, b), { op: "f64.eq" }];
const isInfinite = (value: Instr[]): Instr[] => [...value, { op: "f64.abs" }, f64(Infinity), { op: "f64.eq" }];

/** The reads and writes of a state held in local `state`, and of its partial at the i32 local `index`. */
function stateAccess(type: TypeHandle, state: number) {
  const slot = (index: Instr[]) => [get(state), ...index];
  const partialIndex = (index: number): Instr[] => [get(index), i32(PARTIALS), { op: "i32.add" }];
  const read = (index: Instr[]): Instr[] => [...slot(index), { op: "array.get", typeIdx: type }];
  const write = (index: Instr[], value: Instr[]): Instr[] => [
    ...slot(index),
    ...value,
    { op: "array.set", typeIdx: type },
  ];
  return {
    /** The state param 0 (an externref) into its local. */
    open: [get(0), { op: "any.convert_extern" }, { op: "ref.cast", typeIdx: type }, set(state)] as Instr[],
    header: (index: number) => read([i32(index)]),
    setHeader: (index: number, value: Instr[]) => write([i32(index)], value),
    partial: (index: number) => read(partialIndex(index)),
    setPartial: (index: number, value: Instr[]) => write(partialIndex(index), value),
  };
}

/** `() -> externref`: a new state, which holds no value. */
export function buildSumPreciseNewDefinition(type: TypeHandle): Definition {
  return {
    locals: [],
    body: [i32(SUM_PRECISE_STATE_LENGTH), { op: "array.new_default", typeIdx: type }, { op: "extern.convert_any" }],
  };
}

/** `(x, y) -> (hi, lo)` into the locals: `hi` the rounded `x + y`, `lo` its exact error, where `|x| >= |y|`. */
const twoSum = (x: number, y: number, hi: number, lo: number): Instr[] => [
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
export function buildSumPreciseAddDefinition(type: TypeHandle): Definition {
  const [X, STATE_REF, COUNT_LOCAL, READ, WRITE, Y, HI, LO, SWAP] = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  const s = stateAccess(type, STATE_REF);
  const decide = (state: number): Instr[] => [...s.setHeader(STATE, [f64(state)]), { op: "return" }];
  const stateIs = (state: number): Instr[] => [...s.header(STATE), f64(state), { op: "f64.eq" }];
  /** An infinity of one sign decides the sum, unless the other sign was seen: then it is NaN. */
  const infinity = (value: number, own: number, other: number): Instr[] => [
    get(X),
    f64(value),
    { op: "f64.eq" },
    when([...stateIs(other), when(decide(SUM.notANumber)), ...decide(own)]),
  ];
  /** The larger magnitude of `x` and `y` into `x`: two-sum's precondition. */
  const order: Instr[] = [
    get(X),
    { op: "f64.abs" },
    get(Y),
    { op: "f64.abs" },
    { op: "f64.lt" },
    when([get(X), set(SWAP), get(Y), set(X), get(SWAP), set(Y)]),
  ];
  const lowerByTwo1023: Instr[] = [...signed(TWO_1023, [get(HI)]), { op: "f64.sub" }];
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
    ],
    body: [
      ...s.open,
      ...stateIs(SUM.notANumber),
      when([{ op: "return" }]),
      get(X),
      get(X),
      { op: "f64.ne" },
      when(decide(SUM.notANumber)),
      ...infinity(Infinity, SUM.plusInfinity, SUM.minusInfinity),
      ...infinity(-Infinity, SUM.minusInfinity, SUM.plusInfinity),
      ...s.header(STATE),
      f64(SUM.finite),
      { op: "f64.gt" },
      when([{ op: "return" }]),
      // A zero adds nothing; `+0` alone makes the sum of zeros `+0`.
      get(X),
      f64(0),
      { op: "f64.eq" },
      when([...signed(1, [get(X)]), f64(0), { op: "f64.gt" }, when(decide(SUM.finite)), { op: "return" }]),
      ...s.setHeader(STATE, [f64(SUM.finite)]),
      ...s.header(COUNT),
      { op: "i32.trunc_sat_f64_s" },
      set(COUNT_LOCAL),
      {
        op: "block",
        blockType: EMPTY,
        body: [
          {
            op: "loop",
            blockType: EMPTY,
            body: [
              get(READ),
              get(COUNT_LOCAL),
              { op: "i32.ge_s" },
              { op: "br_if", depth: 1 },
              ...s.partial(READ),
              set(Y),
              ...order,
              ...twoSum(X, Y, HI, LO),
              ...isInfinite([get(HI)]),
              when([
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
              when([...s.setPartial(WRITE, [get(LO)]), get(WRITE), i32(1), { op: "i32.add" }, set(WRITE)]),
              get(HI),
              set(X),
              get(READ),
              i32(1),
              { op: "i32.add" },
              set(READ),
              { op: "br", depth: 0 },
            ],
          },
        ],
      },
      get(X),
      f64(0),
      { op: "f64.ne" },
      when([...s.setPartial(WRITE, [get(X)]), get(WRITE), i32(1), { op: "i32.add" }, set(WRITE)]),
      ...s.setHeader(COUNT, [get(WRITE), { op: "f64.convert_i32_s" }]),
    ],
  };
}

/** `(externref) -> f64`: the sum of the values the state param 0 was given. */
export function buildSumPreciseResultDefinition(type: TypeHandle): Definition {
  const [STATE_REF, TOP, HI, LO, X, Y, OVER] = [1, 2, 3, 4, 5, 6, 7];
  const s = stateAccess(type, STATE_REF);
  const answer = (state: number, value: number): Instr[] => [
    ...s.header(STATE),
    f64(state),
    { op: "f64.eq" },
    when([f64(value), { op: "return" }]),
  ];
  const overflow = [get(OVER)];
  const has = [get(TOP), i32(0), { op: "i32.ge_s" }] as Instr[];
  const lower: Instr[] = [get(TOP), i32(1), { op: "i32.sub" }, set(TOP)];
  const toward = (magnitude: number): Instr[] => [...signed(magnitude, overflow), { op: "return" }];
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
      when([
        // The largest partial, halved, against the overflow, halved: their sum is finite.
        ...has,
        when([...s.partial(TOP), set(Y)]),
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
        when(toward(Infinity)),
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
        when([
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
          when([...sameSign(s.partial(TOP), overflow), { op: "i32.eqz" }, when(toward(Number.MAX_VALUE))]),
          ...toward(Infinity),
        ]),
        get(LO),
        f64(0),
        { op: "f64.ne" },
        when([get(TOP), i32(1), { op: "i32.add" }, set(TOP), ...s.setPartial(TOP, [get(LO)]), f64(0), set(LO)]),
        get(HI),
        f64(2),
        { op: "f64.mul" },
        set(HI),
      ]),
      {
        op: "block",
        blockType: EMPTY,
        body: [
          {
            op: "loop",
            blockType: EMPTY,
            body: [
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
              { op: "br", depth: 0 },
            ],
          },
        ],
      },
      // A half-way `hi` whose error and the next partial point the same way rounds away from `hi`.
      ...has,
      when([
        ...sameSign([get(LO)], s.partial(TOP)),
        when([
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
          when([get(X), set(HI)]),
        ]),
      ]),
      get(HI),
    ],
  };
}

/** The state's type: a mutable array of f64. */
export const createSumPreciseStateType = (): TypeDef => ({
  kind: "array",
  name: "__sum_precise_state",
  element: F64,
  mutable: true,
});
