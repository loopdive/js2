// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Instr, TypeHandle } from "../../../wasm/model/instructions.js";
const int = (value: number): Instr => ({ op: "i32.const", value });
const get = (index: number): Instr => ({ op: "local.get", index });

const I32 = { kind: "i32" } as const;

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
