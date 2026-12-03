// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7700) The RegExp instruction pieces the realm's bodies and the legacy codegen share: a flag test of a matcher
 * ({@link regExpFlagSet}), AdvanceStringIndex ({@link advanceStringIndexInstrs}, which the codegen exec, split and
 * replace protocols import) and the flags read String.prototype.replace makes first ({@link regExpGlobalBody}).
 */
import { REGEXP_GLOBAL_ANSWER } from "../../contracts/native-realm-catalog.js";
import { RE_FLAG_G } from "../../contracts/regexp-bytecode.js";
import type { Instr, LocalDef, TypeHandle } from "../../../wasm/model/instructions.js";
import { i32Const as int, localGet as get, localSet as set, localTee as tee } from "./emit-idioms.js";
import { ORDINARY_OBJECT_COUNT_FIELD } from "./ordinary-object-storage-bodies.js";
import { RE_FIELD_FLAGS } from "./regexp-carrier-layouts.js";

const I32 = { kind: "i32" } as const;

/** `[] → [i32]`: whether the matcher in the local `regexp` has a flag of `mask`. */
export function regExpFlagSet(regexp: number, carrier: TypeHandle, mask: number): Instr[] {
  return [
    get(regexp),
    { op: "struct.get", typeIdx: carrier, fieldIdx: RE_FIELD_FLAGS },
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
): Instr[] {
  const next1: Instr[] = [get(idxLocal), int(1), { op: "i32.add" }];
  const unit = (offset: number): Instr[] => [
    get(flatLocal),
    { op: "struct.get", typeIdx: layout.nativeStr, fieldIdx: 2 },
    get(flatLocal),
    { op: "struct.get", typeIdx: layout.nativeStr, fieldIdx: 1 },
    get(idxLocal),
    { op: "i32.add" },
    int(offset),
    { op: "i32.add" },
    { op: "array.get_u", typeIdx: layout.dataTypeIdx },
  ];
  const isSurrogate = (offset: number, lo: number): Instr[] => [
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
        { op: "struct.get", typeIdx: layout.nativeStr, fieldIdx: 0 },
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

/**
 * `__realm_regexp_global(regexp) -> i32`: whether the RegExp is global, read from its matcher, where its only own
 * property is `lastIndex` (which it is created with and cannot lose). Any other own property may be a `flags`,
 * `global` or `unicode` that Get(R, "flags") would see instead, so the answer is `shadowed`.
 */
export function regExpGlobalBody(d: {
  readonly object: TypeHandle;
  readonly matcherField: number;
  readonly carrier: TypeHandle;
}): { locals: LocalDef[]; body: Instr[] } {
  const [object, matcher] = [1, 2];
  return {
    locals: [
      { name: "object", type: { kind: "ref", typeIdx: d.object } },
      { name: "matcher", type: { kind: "ref", typeIdx: d.carrier } },
    ],
    body: [
      get(0),
      { op: "any.convert_extern" },
      { op: "ref.cast", typeIdx: d.object },
      tee(object),
      { op: "struct.get", typeIdx: d.object, fieldIdx: ORDINARY_OBJECT_COUNT_FIELD },
      int(1),
      { op: "i32.eq" },
      {
        op: "if",
        blockType: { kind: "val", type: I32 },
        then: [
          get(object),
          { op: "struct.get", typeIdx: d.object, fieldIdx: d.matcherField },
          set(matcher),
          ...regExpFlagSet(matcher, d.carrier, RE_FLAG_G),
        ],
        else: [int(REGEXP_GLOBAL_ANSWER.shadowed)],
      },
    ],
  };
}
