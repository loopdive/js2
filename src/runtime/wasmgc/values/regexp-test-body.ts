// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The realm's RegExpBuiltinExec match core, which serves `test` (`__realm_regexp_match`), (#7715) `exec`
 * (`__realm_regexp_exec`, whose Array `realm-regexp-result.ts` builds) and (#7700) `replace`
 * (`realm-regexp-replace.ts`), despite the module's name.
 */
import { RE_FLAG_G, RE_FLAG_U, RE_FLAG_V, RE_FLAG_Y } from "../../contracts/regexp-bytecode.js";
import type { TypeHandle, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { RE_FIELD_FLAGS, RE_FIELD_PROG } from "./regexp-carrier-layouts.js";
import { i32Const as int, ifEmpty, localGet as get, localSet as set } from "./emit-idioms.js";
import {
  codePointStartInstrs,
  regExpFlagSet,
  regExpSearchCall,
  regExpSlotCount,
  type RegExpSearchOperands,
} from "./regexp-shared-instrs.js";
import { hasIndexedAlternativeProgram } from "./regexp-indexed-alternatives.js";
import { andThen, eqz, sel } from "./regexp-pattern-compiler/dsl.js";

const i32 = { kind: "i32" } as const;
const f64 = { kind: "f64" } as const;

function field(local: number, typeIdx: TypeHandle, fieldIdx: number): NeutralInstr[] {
  return [get(local), { op: "record.get", type: typeIdx, field: fieldIdx }];
}

interface RegExpLastIndexAccess {
  /** Read and coerce the receiver's lastIndex to Number. */
  read(): readonly NeutralInstr[];
  /** Store the next index, throwing if the write is rejected. */
  write(value: readonly NeutralInstr[]): readonly NeutralInstr[];
}

export interface RegExpBuiltinExecOperands extends RegExpSearchOperands {
  readonly words: TypeHandle;
  /** The UTF-16 code unit array of a flat string. */
  readonly units: TypeHandle;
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
  /** Per invocation, outside the template replacement loop. */
  prepare(...instructions: NeutralInstr[]): void;
  emit(...instructions: NeutralInstr[]): void;
  local(name: string, type: ValType): number;
  acquireCaptures(slots: number): number;
  readonly lastIndex: RegExpLastIndexAccess;
  /** (#9545) Records a match that the search from `start` on found. */
  readonly matchedFrom?: (start: readonly NeutralInstr[]) => readonly NeutralInstr[];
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
  operands: RegExpBuiltinExecOperands,
  { prepare, emit, local, acquireCaptures, lastIndex, matchedFrom }: RegExpBuiltinExecOutput,
): RegExpBuiltinMatch {
  const { regexp, carrier, words } = operands;
  const slots = local("nslots", i32);
  prepare(...regExpSlotCount(regexp, carrier), set(slots));
  // Every successful search fills the capture slots. A miss reads none and
  // a replacement consumes all substitutions before the next search.
  const captures = acquireCaptures(slots);
  const sticky = local("sticky", i32);
  prepare(...regExpFlagSet(regexp, carrier, RE_FLAG_Y), set(sticky));
  const stateful = local("gy", i32);
  prepare(...regExpFlagSet(regexp, carrier, RE_FLAG_G | RE_FLAG_Y), set(stateful));
  // The conversion happens even when the regexp is neither global nor sticky.
  const index = local("lastindex", f64);
  emit(...lastIndex.read(), set(index));
  const start = local("start", i32);
  const layout = { nativeStr: operands.flatString, dataTypeIdx: operands.units };
  emit(
    get(stateful),
    ifEmpty([
      get(index),
      { op: "i32.trunc_sat_f64_s" },
      set(start),
      ...regExpFlagSet(regexp, carrier, RE_FLAG_U | RE_FLAG_V),
      ifEmpty([...codePointStartInstrs(layout, operands.subject, start), set(start)]),
    ]),
  );
  emit(...regExpSearchCall(operands, slots, [get(start)], [get(sticky)], [get(captures)]));
  const matched = local("matched", i32);
  emit(set(matched));
  if (matchedFrom) emit(get(matched), ifEmpty([...matchedFrom([get(start)])]));
  emit(get(stateful));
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
