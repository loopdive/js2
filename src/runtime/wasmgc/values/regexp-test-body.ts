// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The realm's RegExpBuiltinExec match core, which serves both `test` (`__realm_regexp_match`) and (#7715) `exec`
 * (`__realm_regexp_exec`, whose Array `realm-regexp-result.ts` builds), despite the module's name.
 */
import { RE_FLAG_G, RE_FLAG_Y } from "../../contracts/regexp-bytecode.js";
import type { FuncHandle, Instr, TypeHandle, ValType } from "../../../wasm/model/instructions.js";
import {
  RE_FIELD_CLASS_TABLE,
  RE_FIELD_FLAGS,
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
function regExpSlotCount(regexp: number, carrier: TypeHandle): Instr[] {
  return [
    ...field(regexp, carrier, RE_FIELD_NGROUPS),
    int(2),
    { op: "i32.mul" },
    ...field(regexp, carrier, RE_FIELD_NSCRATCH),
    { op: "i32.add" },
  ];
}

interface RegExpLastIndexAccess {
  /** Read and coerce the receiver's lastIndex to Number. */
  read(): readonly Instr[];
  /** Store the next index, throwing if the write is rejected. */
  write(value: readonly Instr[]): readonly Instr[];
}

export interface RegExpBuiltinExecOperands {
  readonly regexp: number;
  readonly subject: number;
  readonly carrier: TypeHandle;
  readonly flatString: TypeHandle;
  readonly words: TypeHandle;
  readonly search: FuncHandle;
}

interface RegExpBuiltinExecOutput {
  emit(...instructions: Instr[]): void;
  local(name: string, type: ValType): number;
  acquireCaptures(slots: number): number;
  readonly lastIndex: RegExpLastIndexAccess;
}

/** The locals RegExpBuiltinExec leaves: whether it matched (i32), and the VM's capture slots. */
export interface RegExpBuiltinMatch {
  readonly matched: number;
  readonly captures: number;
}

/**
 * RegExpBuiltinExec after dispatch and ToString, up to its result: the VM search from lastIndex and the lastIndex
 * update. `test` answers `matched`; `exec` builds its Array from the captures (`realm-regexp-result.ts`).
 */
export function emitRegExpBuiltinExec(
  { regexp, subject, carrier, flatString, words, search }: RegExpBuiltinExecOperands,
  { emit, local, acquireCaptures, lastIndex }: RegExpBuiltinExecOutput,
): RegExpBuiltinMatch {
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
  return { matched, captures };
}
