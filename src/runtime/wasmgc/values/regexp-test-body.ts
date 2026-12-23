// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The realm's RegExpBuiltinExec match core, which serves `test` (`__realm_regexp_match`), (#7715) `exec`
 * (`__realm_regexp_exec`, whose Array `realm-regexp-result.ts` builds) and (#7700) `replace`
 * (`realm-regexp-replace.ts`), despite the module's name.
 */
import { RE_FLAG_G, RE_FLAG_Y } from "../../contracts/regexp-bytecode.js";
import type { FuncHandle, TypeHandle, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  RE_FIELD_CLASS_TABLE,
  RE_FIELD_FLAGS,
  RE_FIELD_NGROUPS,
  RE_FIELD_NSCRATCH,
  RE_FIELD_PROG,
} from "./regexp-carrier-layouts.js";
import { i32Const as int, localGet as get, localSet as set } from "./emit-idioms.js";
import { regExpFlagSet } from "./regexp-shared-instrs.js";
import {
  NATIVE_STR_FIELD_DATA,
  NATIVE_STR_FIELD_LEN,
  NATIVE_STR_FIELD_OFF,
  flatStringField,
} from "./string-layouts.js";
import { hasIndexedAlternativeProgram } from "./regexp-indexed-alternatives.js";
import { andThen, eqz, sel } from "./regexp-pattern-compiler/dsl.js";

const i32 = { kind: "i32" } as const;
const f64 = { kind: "f64" } as const;

function field(local: number, typeIdx: TypeHandle, fieldIdx: number): NeutralInstr[] {
  return [get(local), { op: "record.get", type: typeIdx, field: fieldIdx }];
}

/** The VM capture array includes two slots per group and the progress-guard scratch slots. */
function regExpSlotCount(regexp: number, carrier: TypeHandle): NeutralInstr[] {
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
  read(): readonly NeutralInstr[];
  /** Store the next index, throwing if the write is rejected. */
  write(value: readonly NeutralInstr[]): readonly NeutralInstr[];
}

export interface RegExpBuiltinExecOperands {
  readonly regexp: number;
  readonly subject: number;
  readonly carrier: TypeHandle;
  readonly flatString: TypeHandle;
  readonly words: TypeHandle;
  readonly search: FuncHandle;
}

/** Only the built-in Boolean matcher can discard the capture result of an authenticated indexed program. */
export function indexedBooleanCaptureArray(
  { regexp, carrier, words }: Pick<RegExpBuiltinExecOperands, "regexp" | "carrier" | "words">,
  program: number,
  emptyCaptures: number,
  ordinary: NeutralInstr[],
): NeutralInstr[] {
  const indexedWithoutFlags = andThen(eqz(field(regexp, carrier, RE_FIELD_FLAGS)), [
    ...field(regexp, carrier, RE_FIELD_PROG),
    set(program),
    ...hasIndexedAlternativeProgram(words, program),
  ]);
  return sel(
    { kind: "ref", typeIdx: words },
    indexedWithoutFlags,
    [{ op: "global.get", index: emptyCaptures }],
    ordinary,
  );
}

interface RegExpBuiltinExecOutput {
  emit(...instructions: NeutralInstr[]): void;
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
    ...flatStringField(subject, flatString, NATIVE_STR_FIELD_DATA),
    ...flatStringField(subject, flatString, NATIVE_STR_FIELD_OFF),
    ...flatStringField(subject, flatString, NATIVE_STR_FIELD_LEN),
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
          then: [get(captures), int(1), { op: "sequence.get", type: words }, { op: "f64.convert_i32_s" }],
          else: [{ op: "f64.const", value: 0 }],
        },
      ]),
    ],
  });
  return { matched, captures };
}
