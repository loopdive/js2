// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7700) The RegExp instruction pieces the realm's bodies and the legacy codegen share: a flag test of a matcher
 * ({@link regExpFlagSet}) and AdvanceStringIndex ({@link advanceStringIndexInstrs}, which the codegen exec, split and
 * replace protocols import).
 */
import type { TypeHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { i32Const as int, localGet as get } from "./emit-idioms.js";
import { RE_FIELD_FLAGS } from "./regexp-carrier-layouts.js";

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
