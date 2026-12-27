// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7700) The RegExp instruction pieces the realm's bodies and the legacy codegen share: a flag test of a matcher
 * ({@link regExpFlagSet}) and AdvanceStringIndex ({@link advanceStringIndexInstrs}, which the codegen exec, split and
 * replace protocols import).
 */
import type { FuncHandle, TypeHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { i32Const as int, localGet as get } from "./emit-idioms.js";
import {
  RE_FIELD_CLASS_TABLE,
  RE_FIELD_FLAGS,
  RE_FIELD_NGROUPS,
  RE_FIELD_NSCRATCH,
  RE_FIELD_PROG,
} from "./regexp-carrier-layouts.js";
import {
  NATIVE_STR_FIELD_DATA,
  NATIVE_STR_FIELD_LEN,
  NATIVE_STR_FIELD_OFF,
  flatStringField,
} from "./string-layouts.js";

const I32 = { kind: "i32" } as const;

/** `[] → [i32]`: whether the matcher in the local `regexp` has a flag of `mask`. */
export function regExpFlagSet(regexp: number, carrier: TypeHandle, mask: number): NeutralInstr[] {
  return [
    get(regexp),
    { op: "record.get", type: carrier, field: RE_FIELD_FLAGS },
    int(mask),
    { op: "i32.and" },
    int(0),
    { op: "i32.ne" },
  ];
}

const matcherField = (regexp: number, carrier: TypeHandle, field: number): NeutralInstr[] => [
  get(regexp),
  { op: "record.get", type: carrier, field },
];

/** The length of the VM's capture array: two slots per group and the progress-guard scratch slots. */
export function regExpSlotCount(regexp: number, carrier: TypeHandle): NeutralInstr[] {
  return [
    ...matcherField(regexp, carrier, RE_FIELD_NGROUPS),
    int(2),
    { op: "i32.mul" },
    ...matcherField(regexp, carrier, RE_FIELD_NSCRATCH),
    { op: "i32.add" },
  ];
}

export interface RegExpSearchOperands {
  /** The locals of the matcher and of the flat subject. */
  readonly regexp: number;
  readonly subject: number;
  readonly carrier: TypeHandle;
  readonly flatString: TypeHandle;
  readonly search: FuncHandle;
}

/**
 * `[] → [i32]`: whether the VM finds the matcher in the subject from `start` on, or there alone with `sticky`; the match
 * is then in `captures`, whose length the local `slots` holds.
 */
export function regExpSearchCall(
  { regexp, subject, carrier, flatString, search }: RegExpSearchOperands,
  slots: number,
  start: readonly NeutralInstr[],
  sticky: readonly NeutralInstr[],
  captures: readonly NeutralInstr[],
): NeutralInstr[] {
  return [
    ...matcherField(regexp, carrier, RE_FIELD_PROG),
    ...matcherField(regexp, carrier, RE_FIELD_CLASS_TABLE),
    get(slots),
    ...flatStringField(subject, flatString, NATIVE_STR_FIELD_DATA),
    ...flatStringField(subject, flatString, NATIVE_STR_FIELD_OFF),
    ...flatStringField(subject, flatString, NATIVE_STR_FIELD_LEN),
    ...start,
    ...sticky,
    ...captures,
    { op: "call", funcIdx: search },
  ];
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
): NeutralInstr[] {
  const next1: NeutralInstr[] = [get(idxLocal), int(1), { op: "i32.add" }];
  const unit = (offset: number): NeutralInstr[] => [
    get(flatLocal),
    { op: "record.get", type: layout.nativeStr, field: 2 },
    get(flatLocal),
    { op: "record.get", type: layout.nativeStr, field: 1 },
    get(idxLocal),
    { op: "i32.add" },
    int(offset),
    { op: "i32.add" },
    { op: "sequence.get_unsigned", type: layout.dataTypeIdx },
  ];
  const isSurrogate = (offset: number, lo: number): NeutralInstr[] => [
    ...unit(offset),
    int(0xfc00),
    { op: "i32.and" },
    int(lo),
    { op: "i32.eq" },
  ];
  return [
    get(unicodeLocal),
    {
      op: "if",
      blockType: { kind: "val", type: I32 },
      then: [
        // index + 1 >= len ⇒ there is no trail unit to pair with.
        ...next1,
        get(flatLocal),
        { op: "record.get", type: layout.nativeStr, field: 0 },
        { op: "i32.ge_s" },
        {
          op: "if",
          blockType: { kind: "val", type: I32 },
          then: next1,
          else: [
            ...isSurrogate(0, 0xd800),
            {
              op: "if",
              blockType: { kind: "val", type: I32 },
              then: [
                ...isSurrogate(1, 0xdc00),
                {
                  op: "if",
                  blockType: { kind: "val", type: I32 },
                  then: [get(idxLocal), int(2), { op: "i32.add" }],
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
