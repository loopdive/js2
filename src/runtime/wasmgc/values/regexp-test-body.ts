// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The realm's RegExpBuiltinExec match core, which serves `test` (`__realm_regexp_match`), (#7715) `exec`
 * (`__realm_regexp_exec`, whose Array `realm-regexp-result.ts` builds) and (#7700) `replace`
 * (`realm-regexp-replace.ts`), despite the module's name; and the RegExp pieces those bodies and the legacy codegen
 * share: a flag test ({@link regExpFlagSet}) and AdvanceStringIndex ({@link advanceStringIndexInstrs}).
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
import { i32Const as int, localGet as get, localSet as set } from "./emit-idioms.js";

const i32 = { kind: "i32" } as const;
const f64 = { kind: "f64" } as const;

function field(local: number, typeIdx: TypeHandle, fieldIdx: number): Instr[] {
  return [get(local), { op: "struct.get", typeIdx, fieldIdx }];
}

/** `[] → [i32]`: whether the matcher in the local `regexp` has a flag of `mask`. */
export function regExpFlagSet(regexp: number, carrier: TypeHandle, mask: number): Instr[] {
  return [...field(regexp, carrier, RE_FIELD_FLAGS), int(mask), { op: "i32.and" }, int(0), { op: "i32.ne" }];
}

/**
 * `[] → [i32]` — §22.2.7.3 **AdvanceStringIndex**(S, index, unicode).
 *
 * `index + 1`, except that in unicode mode a lead surrogate followed by a trail
 * surrogate advances by 2 so the loop never splits an astral code point. The
 * code units are read straight out of the flattened subject's backing array
 * (`data[off + i]`), the same reader the matcher itself uses.
 */
export function advanceStringIndexInstrs(
  layout: { readonly nativeStr: TypeHandle; readonly dataTypeIdx: TypeHandle },
  flatLocal: number,
  idxLocal: number,
  unicodeLocal: number,
): Instr[] {
  const next1: Instr[] = [{ op: "local.get", index: idxLocal }, { op: "i32.const", value: 1 }, { op: "i32.add" }];
  const unit = (offset: number): Instr[] => [
    { op: "local.get", index: flatLocal },
    { op: "struct.get", typeIdx: layout.nativeStr, fieldIdx: 2 },
    { op: "local.get", index: flatLocal },
    { op: "struct.get", typeIdx: layout.nativeStr, fieldIdx: 1 },
    { op: "local.get", index: idxLocal },
    { op: "i32.add" },
    { op: "i32.const", value: offset },
    { op: "i32.add" },
    { op: "array.get_u", typeIdx: layout.dataTypeIdx },
  ];
  const isSurrogate = (offset: number, lo: number): Instr[] => [
    ...unit(offset),
    { op: "i32.const", value: 0xfc00 },
    { op: "i32.and" },
    { op: "i32.const", value: lo },
    { op: "i32.eq" },
  ];
  return [
    { op: "local.get", index: unicodeLocal },
    {
      op: "if",
      blockType: { kind: "val", type: i32 },
      then: [
        // index + 1 >= len ⇒ there is no trail unit to pair with.
        ...next1,
        { op: "local.get", index: flatLocal },
        { op: "struct.get", typeIdx: layout.nativeStr, fieldIdx: 0 },
        { op: "i32.ge_s" },
        {
          op: "if",
          blockType: { kind: "val", type: i32 },
          then: next1,
          else: [
            ...isSurrogate(0, 0xd800),
            {
              op: "if",
              blockType: { kind: "val", type: i32 },
              then: [
                ...isSurrogate(1, 0xdc00),
                {
                  op: "if",
                  blockType: { kind: "val", type: i32 },
                  then: [{ op: "local.get", index: idxLocal }, { op: "i32.const", value: 2 }, { op: "i32.add" }],
                  else: next1,
                },
              ],
              else: next1,
            },
          ],
        },
      ],
      else: next1,
    },
  ];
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
  emit(...regExpFlagSet(regexp, carrier, RE_FLAG_Y), set(sticky));
  const stateful = local("gy", i32);
  emit(...regExpFlagSet(regexp, carrier, RE_FLAG_G | RE_FLAG_Y), set(stateful));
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
