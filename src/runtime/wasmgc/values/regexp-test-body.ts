// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { RE_FLAG_G, RE_FLAG_Y } from "../../contracts/regexp-bytecode.js";
import type { FuncHandle, Instr, TypeHandle, ValType } from "../../../wasm/model/instructions.js";
import {
  RE_FIELD_CLASS_TABLE,
  RE_FIELD_FLAGS,
  RE_FIELD_LASTINDEX,
  RE_FIELD_LASTINDEX_RAW_PRESENT,
  RE_FIELD_NGROUPS,
  RE_FIELD_NSCRATCH,
  RE_FIELD_PROG,
} from "./regexp-carrier-layouts.js";

const get = (index: number): Instr => ({ op: "local.get", index });
const set = (index: number): Instr => ({ op: "local.set", index });
const int = (value: number): Instr => ({ op: "i32.const", value });
const i32 = { kind: "i32" } as const;
const f64 = { kind: "f64" } as const;

function field(local: number, typeIdx: TypeHandle, fieldIdx: number): Instr[] {
  return [get(local), { op: "struct.get", typeIdx, fieldIdx }];
}

/** The VM capture array includes two slots per group and the progress-guard scratch slots. */
export function regExpSlotCount(regexp: number, carrier: TypeHandle): Instr[] {
  return [
    ...field(regexp, carrier, RE_FIELD_NGROUPS),
    int(2),
    { op: "i32.mul" },
    ...field(regexp, carrier, RE_FIELD_NSCRATCH),
    { op: "i32.add" },
  ];
}

/** Select the raw lastIndex (after caller-owned ToNumber) or its numeric slot. */
export function regExpLastIndexNumber(regexp: number, carrier: TypeHandle, rawToNumber: Instr[]): Instr[] {
  return [
    ...field(regexp, carrier, RE_FIELD_LASTINDEX_RAW_PRESENT),
    {
      op: "if",
      blockType: { kind: "val", type: f64 },
      then: rawToNumber,
      else: field(regexp, carrier, RE_FIELD_LASTINDEX),
    },
  ];
}

/** Write through the standalone matcher's inline lastIndex storage. */
export function storeNativeRegExpLastIndex(
  regexp: number,
  carrier: TypeHandle,
  value: readonly Instr[],
  guard: readonly Instr[],
): Instr[] {
  return [
    ...guard,
    get(regexp),
    ...value,
    { op: "struct.set", typeIdx: carrier, fieldIdx: RE_FIELD_LASTINDEX },
    get(regexp),
    int(0),
    { op: "struct.set", typeIdx: carrier, fieldIdx: RE_FIELD_LASTINDEX_RAW_PRESENT },
  ];
}

export interface RegExpLastIndexAccess {
  /** Read and coerce the receiver's lastIndex to Number. */
  read(): readonly Instr[];
  /** Store the next index, throwing if the write is rejected. */
  write(value: readonly Instr[]): readonly Instr[];
}

interface RegExpBuiltinTestOperands {
  readonly regexp: number;
  readonly subject: number;
  readonly carrier: TypeHandle;
  readonly flatString: TypeHandle;
  readonly words: TypeHandle;
  readonly search: FuncHandle;
}

interface RegExpBuiltinTestOutput {
  emit(...instructions: Instr[]): void;
  local(name: string, type: ValType): number;
  acquireCaptures(slots: number): number;
  releaseCaptures(captures: number): void;
  readonly lastIndex: RegExpLastIndexAccess;
}

/** Built-in match path after dispatch and ToString, leaving the Boolean as i32. */
export function emitRegExpBuiltinTest(
  { regexp, subject, carrier, flatString, words, search }: RegExpBuiltinTestOperands,
  { emit, local, acquireCaptures, releaseCaptures, lastIndex }: RegExpBuiltinTestOutput,
): void {
  const slots = local("nslots", i32);
  emit(...regExpSlotCount(regexp, carrier), set(slots));
  const captures = acquireCaptures(slots);
  const sticky = local("sticky", i32);
  const flagSet = (mask: number): Instr[] => [
    ...field(regexp, carrier, RE_FIELD_FLAGS),
    int(mask),
    { op: "i32.and" },
    int(0),
    { op: "i32.ne" },
  ];
  emit(...flagSet(RE_FLAG_Y), set(sticky));
  const stateful = local("gy", i32);
  emit(...flagSet(RE_FLAG_G | RE_FLAG_Y), set(stateful));
  // The conversion happens even when the regexp is neither global nor sticky.
  const index = local("lastindex", f64);
  emit(...lastIndex.read(), set(index));
  emit(
    ...field(regexp, carrier, RE_FIELD_PROG),
    ...field(regexp, carrier, RE_FIELD_CLASS_TABLE),
    get(slots),
    ...field(subject, flatString, 2), // UTF-16 array
    ...field(subject, flatString, 1), // offset
    ...field(subject, flatString, 0), // length
    get(stateful),
    {
      op: "if",
      blockType: { kind: "val", type: i32 },
      then: [get(index), { op: "i32.trunc_sat_f64_s" }],
      else: [int(0)],
    },
    get(sticky),
    get(captures),
    { op: "call", funcIdx: search },
  );
  const matched = local("matched", i32);
  emit(set(matched), get(stateful));
  emit({
    op: "if",
    blockType: { kind: "empty" },
    then: [
      ...lastIndex.write([
        get(matched),
        {
          op: "if",
          blockType: { kind: "val", type: f64 },
          then: [get(captures), int(1), { op: "array.get", typeIdx: words }, { op: "f64.convert_i32_s" }],
          else: [{ op: "f64.const", value: 0 }],
        },
      ]),
    ],
  });
  releaseCaptures(captures);
  emit(get(matched));
}
