// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7700) The RegExp instruction pieces the realm's bodies and the legacy codegen share: a flag test of a matcher
 * ({@link regExpFlagSet}), AdvanceStringIndex ({@link advanceStringIndexInstrs}, which the codegen exec, split and
 * replace protocols import) and its counterpart {@link codePointStartInstrs}.
 */
import type { FuncHandle, TypeHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { i32Const as int, localGet as get } from "./emit-idioms.js";
import { add, and, andThen, eq, gt, lt, sub } from "./regexp-pattern-compiler/dsl.js";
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

interface UnitLayout {
  readonly nativeStr: TypeHandle;
  readonly dataTypeIdx: TypeHandle;
}

/**
 * Whether the code units at `index + offset` and after it, both in the flat string, are a surrogate pair. They are read
 * straight out of its backing array (`data[off + i]`), as the matcher does.
 */
function pairAt({ nativeStr, dataTypeIdx }: UnitLayout, flat: number, index: number, offset: number): NeutralInstr[] {
  const isSurrogate = (at: number, first: number): NeutralInstr[] =>
    eq(
      and(
        [
          ...flatStringField(flat, nativeStr, NATIVE_STR_FIELD_DATA),
          ...add(add(flatStringField(flat, nativeStr, NATIVE_STR_FIELD_OFF), [get(index)]), [int(at)]),
          { op: "sequence.get_unsigned", type: dataTypeIdx },
        ],
        [int(0xfc00)],
      ),
      [int(first)],
    );
  return andThen(isSurrogate(offset, 0xd800), isSurrogate(offset + 1, 0xdc00));
}

/**
 * `[] → [i32]` — §22.2.7.3 **AdvanceStringIndex**(S, index, unicode): `index + 1`, or in unicode mode `index + 2` past
 * a surrogate pair, so the loop never splits an astral code point.
 */
export function advanceStringIndexInstrs(
  layout: UnitLayout,
  flatLocal: number,
  idxLocal: number,
  unicodeLocal: number,
): NeutralInstr[] {
  const next = add([get(idxLocal)], [int(1)]);
  const hasNext = lt(next, flatStringField(flatLocal, layout.nativeStr, NATIVE_STR_FIELD_LEN));
  return add(next, andThen([get(unicodeLocal)], andThen(hasNext, pairAt(layout, flatLocal, idxLocal, 0))));
}

/** `[] → [i32]`: where the code point starts that `index` lies in, which is where fullUnicode matches from (§22.2.7.2). */
export function codePointStartInstrs(layout: UnitLayout, flatLocal: number, idxLocal: number): NeutralInstr[] {
  const length = flatStringField(flatLocal, layout.nativeStr, NATIVE_STR_FIELD_LEN);
  const inside = and(gt([get(idxLocal)], [int(0)]), lt([get(idxLocal)], length));
  return sub([get(idxLocal)], andThen(inside, pairAt(layout, flatLocal, idxLocal, -1)));
}
