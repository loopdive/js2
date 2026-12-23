// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
const i32: ValType = { kind: "i32" };
/** Build an i32 WasmGC array from a constant number list via array.new_fixed. */
export function buildConstI32Array(table: readonly number[], arrTypeIdx: number): NeutralInstr[] {
  const out: NeutralInstr[] = [];
  for (const v of table) out.push({ op: "i32.const", value: v });
  out.push({ op: "sequence.new_fixed", type: arrTypeIdx, length: table.length });
  return out;
}

/** Binary-search Unicode simple case runs by code point. */
export function buildCaseSimpleDefinition(i32ArrTypeIdx: number): { locals: LocalDef[]; body: NeutralInstr[] } {
  // params: ch(0), runs(1)
  // locals: lo(2), hi(3), mid(4), midBase(5), start(6), count(7), stride(8),
  //         delta(9), off(10), n(11 = runs.len)
  const CH = 0,
    RUNS = 1,
    LO = 2,
    HI = 3,
    MID = 4,
    BASE = 5,
    START = 6,
    COUNT = 7,
    STRIDE = 8,
    DELTA = 9,
    OFF = 10,
    N = 11;
  const get = (i: number): PlainInstr => ({ op: "local.get", index: i });
  const set = (i: number): PlainInstr => ({ op: "local.set", index: i });
  const c = (value: number): PlainInstr => ({ op: "i32.const", value });
  const runsGet = (idxInstrs: NeutralInstr[]): NeutralInstr[] => [
    get(RUNS),
    ...idxInstrs,
    { op: "sequence.get", type: i32ArrTypeIdx },
  ];
  const body: NeutralInstr[] = [
    // n = runs.len / 4
    get(RUNS),
    { op: "sequence.length" },
    c(2),
    { op: "i32.shr_u" }, // /4 via >>2
    set(N),
    // lo=0; hi = tupleCount = runs.len/4
    c(0),
    set(LO),
    get(N),
    set(HI),
    // binary search for greatest start <= ch  → result tuple index in LO-1 region.
    // Standard upper_bound: find first start > ch, then candidate = that-1.
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            // if lo>=hi break
            get(LO),
            get(HI),
            { op: "i32.ge_u" },
            { op: "br_if", depth: 1 },
            // mid=(lo+hi)/2 ; midBase=mid*4
            get(LO),
            get(HI),
            { op: "i32.add" },
            c(1),
            { op: "i32.shr_u" },
            set(MID),
            get(MID),
            c(2),
            { op: "i32.shl" }, // *4
            set(BASE),
            // start = runs[midBase]
            ...runsGet([get(BASE)]),
            set(START),
            // if start > ch: hi=mid else lo=mid+1
            get(START),
            get(CH),
            { op: "i32.gt_s" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [get(MID), set(HI)],
              else: [get(MID), c(1), { op: "i32.add" }, set(LO)],
            },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
    // candidate tuple index = lo-1. If lo==0 → no run → return ch.
    get(LO),
    { op: "i32.eqz" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [get(CH), { op: "return" }],
    },
    // base = (lo-1)*4
    get(LO),
    c(1),
    { op: "i32.sub" },
    c(2),
    { op: "i32.shl" },
    set(BASE),
    // load start,count,stride,delta
    ...runsGet([get(BASE)]),
    set(START),
    ...runsGet([get(BASE), c(1), { op: "i32.add" }]),
    set(COUNT),
    ...runsGet([get(BASE), c(2), { op: "i32.add" }]),
    set(STRIDE),
    ...runsGet([get(BASE), c(3), { op: "i32.add" }]),
    set(DELTA),
    // off = ch - start
    get(CH),
    get(START),
    { op: "i32.sub" },
    set(OFF),
    // membership: off>=0 always (start<=ch). stride==1 → off<count;
    // stride==2 → off even && off/2<count.
    get(STRIDE),
    c(1),
    { op: "i32.eq" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        // off < count ?
        get(OFF),
        get(COUNT),
        { op: "i32.lt_u" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [get(CH), get(DELTA), { op: "i32.add" }, { op: "return" }],
        },
      ],
      else: [
        // stride 2: off even and (off>>1)<count
        get(OFF),
        c(1),
        { op: "i32.and" },
        { op: "i32.eqz" },
        get(OFF),
        c(1),
        { op: "i32.shr_u" },
        get(COUNT),
        { op: "i32.lt_u" },
        { op: "i32.and" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [get(CH), get(DELTA), { op: "i32.add" }, { op: "return" }],
        },
      ],
    },
    // no mapping
    get(CH),
  ];
  return {
    locals: [
      { name: "", type: i32 }, // LO
      { name: "", type: i32 }, // HI
      { name: "", type: i32 }, // MID
      { name: "", type: i32 }, // BASE
      { name: "", type: i32 }, // START
      { name: "", type: i32 }, // COUNT
      { name: "", type: i32 }, // STRIDE
      { name: "", type: i32 }, // DELTA
      { name: "", type: i32 }, // OFF
      { name: "", type: i32 }, // N
    ],
    body,
  };
}

/** Search sorted inclusive Unicode code-point ranges. */
export function buildCaseRangeDefinition(i32ArrTypeIdx: number): { locals: LocalDef[]; body: NeutralInstr[] } {
  // params: ch(0), ranges(1); locals: lo(2), hi(3), mid(4), base(5),
  // start(6), end(7)
  const CH = 0,
    RANGES = 1,
    LO = 2,
    HI = 3,
    MID = 4,
    BASE = 5,
    START = 6,
    END = 7;
  const get = (i: number): PlainInstr => ({ op: "local.get", index: i });
  const set = (i: number): PlainInstr => ({ op: "local.set", index: i });
  const c = (value: number): PlainInstr => ({ op: "i32.const", value });
  const rangeGet = (idxInstrs: NeutralInstr[]): NeutralInstr[] => [
    get(RANGES),
    ...idxInstrs,
    { op: "sequence.get", type: i32ArrTypeIdx },
  ];
  const body: NeutralInstr[] = [
    c(0),
    set(LO),
    get(RANGES),
    { op: "sequence.length" },
    c(1),
    { op: "i32.shr_u" },
    set(HI),
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            get(LO),
            get(HI),
            { op: "i32.ge_u" },
            { op: "br_if", depth: 1 },
            get(LO),
            get(HI),
            { op: "i32.add" },
            c(1),
            { op: "i32.shr_u" },
            set(MID),
            get(MID),
            c(1),
            { op: "i32.shl" },
            set(BASE),
            ...rangeGet([get(BASE)]),
            set(START),
            get(CH),
            get(START),
            { op: "i32.lt_u" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [get(MID), set(HI)],
              else: [
                ...rangeGet([get(BASE), c(1), { op: "i32.add" }]),
                set(END),
                get(CH),
                get(END),
                { op: "i32.le_u" },
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: [c(1), { op: "return" }],
                },
                get(MID),
                c(1),
                { op: "i32.add" },
                set(LO),
              ],
            },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
    c(0),
  ];
  return {
    locals: [
      { name: "", type: i32 },
      { name: "", type: i32 },
      { name: "", type: i32 },
      { name: "", type: i32 },
      { name: "", type: i32 },
      { name: "", type: i32 },
    ],
    body,
  };
}
