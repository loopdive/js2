// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { FULL_DATA_DESCRIPTOR } from "../../../shared/contracts/descriptor-word.js";
import type { FuncHandle, Instr, LocalDef } from "../../../wasm/model/instructions.js";
import type { NativeStringLayout } from "./string-layouts.js";

interface SplitOperands {
  readonly strings: NativeStringLayout;
  readonly flatten: FuncHandle;
  readonly indexOf: FuncHandle;
  readonly createArray: FuncHandle;
  readonly defineData: FuncHandle;
  readonly indexKey: FuncHandle;
}

const get = (index: number): Instr => ({ op: "local.get", index });
const put = (index: number): Instr => ({ op: "local.set", index });
const i32 = (value: number): Instr => ({ op: "i32.const", value });
const f64 = (value: number): Instr => ({ op: "f64.const", value });
const call = (funcIdx: FuncHandle): Instr => ({ op: "call", funcIdx });
const empty = { kind: "empty" } as const;

const SUBJECT = 3,
  SEPARATOR = 4,
  ARRAY = 5,
  LIMIT = 6,
  COUNT = 7,
  SIZE = 8,
  PREVIOUS = 9,
  CURSOR = 10,
  START = 11,
  END = 12;

/** Split on UTF-16 code units using the realm's existing indexOf and ordinary array property definitions. */
export function buildStringSplitDefinition(d: SplitOperands): { locals: LocalDef[]; body: Instr[] } {
  const { anyStrTypeIdx, nativeStrTypeIdx: flat } = d.strings;
  const field = (local: number, fieldIdx: number): Instr[] => [
    get(local),
    { op: "struct.get", typeIdx: flat, fieldIdx },
  ];
  const flatten = (param: number, slot: number): Instr[] => [
    get(param),
    { op: "any.convert_extern" },
    { op: "ref.cast", typeIdx: anyStrTypeIdx },
    call(d.flatten),
    put(slot),
  ];
  // Reuse the subject's UTF-16 storage for the range [start, end).
  const range = (start: number, end: number): Instr[] => [
    get(end),
    get(start),
    { op: "i32.sub" },
    ...field(SUBJECT, 1),
    get(start),
    { op: "i32.add" },
    ...field(SUBJECT, 2),
    { op: "struct.new", typeIdx: flat },
    { op: "extern.convert_any" },
  ];
  const append = (value: Instr[]): Instr[] => [
    get(ARRAY),
    get(COUNT),
    call(d.indexKey),
    ...value,
    f64(FULL_DATA_DESCRIPTOR),
    call(d.defineData),
    get(COUNT),
    i32(1),
    { op: "i32.add" },
    put(COUNT),
  ];
  const done: Instr[] = [get(ARRAY), { op: "return" }];
  const loop: Instr[] = [
    get(CURSOR),
    get(SIZE),
    { op: "i32.ge_u" },
    { op: "br_if", depth: 1 },
    get(SUBJECT),
    { op: "extern.convert_any" },
    get(SEPARATOR),
    { op: "extern.convert_any" },
    get(CURSOR),
    call(d.indexOf),
    put(START),
    // indexOf returns -1 on a miss, which sorts after every valid unsigned index.
    get(START),
    get(SIZE),
    { op: "i32.ge_u" },
    { op: "br_if", depth: 1 },
    get(START),
    ...field(SEPARATOR, 0),
    { op: "i32.add" },
    put(END),
    get(END),
    get(PREVIOUS),
    { op: "i32.eq" },
    {
      op: "if",
      blockType: empty,
      then: [get(START), i32(1), { op: "i32.add" }, put(CURSOR)],
      else: [
        ...append(range(PREVIOUS, START)),
        get(COUNT),
        get(LIMIT),
        { op: "i32.eq" },
        { op: "if", blockType: empty, then: done },
        get(END),
        put(PREVIOUS),
        get(END),
        put(CURSOR),
      ],
    },
    { op: "br", depth: 0 },
  ];
  const ref = { kind: "ref", typeIdx: flat } as const;
  const int = { kind: "i32" } as const;
  return {
    locals: [
      { name: "subject", type: ref },
      { name: "separator", type: ref },
      { name: "array", type: { kind: "externref" } },
      ...["limit", "count", "size", "previous", "cursor", "start", "end"].map((name) => ({ name, type: int })),
    ],
    body: [
      ...toUint32(2),
      put(LIMIT),
      f64(0),
      call(d.createArray),
      put(ARRAY),
      get(LIMIT),
      { op: "i32.eqz" },
      { op: "if", blockType: empty, then: done },
      get(1),
      { op: "ref.is_null" },
      { op: "if", blockType: empty, then: [...append([get(0)]), ...done] },
      ...flatten(0, SUBJECT),
      ...flatten(1, SEPARATOR),
      ...field(SUBJECT, 0),
      put(SIZE),
      get(SIZE),
      ...field(SEPARATOR, 0),
      { op: "i32.or" },
      { op: "i32.eqz" },
      { op: "if", blockType: empty, then: done },
      { op: "block", blockType: empty, body: [{ op: "loop", blockType: empty, body: loop }] },
      ...append(range(PREVIOUS, SIZE)),
      get(ARRAY),
    ],
  };
}

/** Reduce modulo 2^32 before converting; NaN and the remainder of Infinity saturate to zero. */
function toUint32(local: number): Instr[] {
  return [
    get(local),
    get(local),
    f64(2 ** 32),
    { op: "f64.div" },
    { op: "f64.trunc" },
    f64(2 ** 32),
    { op: "f64.mul" },
    { op: "f64.sub" },
    { op: "i64.trunc_sat_f64_s" },
    { op: "i32.wrap_i64" },
  ];
}
