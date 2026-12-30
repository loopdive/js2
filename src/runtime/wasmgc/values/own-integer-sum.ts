// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10582) Object.keys followed by a reduction that only observes the sum. */
import { SMALL_INTEGER } from "../../../wasm/model/neutral-instructions.js";
import type { Definition } from "./dense-array-bodies.js";
import { f64Const, i32Const, localGet, localSet, localSlotTable, objectAs, objectIs } from "./emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import {
  admitPlainObject,
  eachEntry,
  entryField,
  objectField,
  type PlainObjectOperands,
  refuseSymbol,
  refuseUnlessData,
  SCAN_DEPTH,
  scanSlots,
} from "./plain-own-entries.js";

/** An i31 has magnitude at most 2^30. With at most 2^22 live entries every partial sum
 * is exact in any order, including for array-index names. No conversion or user read
 * precedes a miss. NaN is outside the result range. */
export function ownIntegerSum(d: PlainObjectOperands): Definition {
  const { locals, at } = localSlotTable(1, {
    ...scanSlots(d),
    sum: { name: "sum", type: { kind: "f64" } },
  });
  const { owner, sum } = at;
  const value = entryField(d, at, PROP_ENTRY_FIELD.value);
  return {
    locals,
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          ...admitPlainObject(d, owner),
          ...objectField(d, owner, OBJECT_FIELD.props),
          { op: "object.is_null" },
          { op: "br_if", depth: 0 },
          ...objectField(d, owner, OBJECT_FIELD.count),
          i32Const(1 << 22),
          { op: "i32.gt_u" },
          { op: "br_if", depth: 0 },
          ...eachEntry(d, at, owner, [
            ...refuseUnlessData(d, at, SCAN_DEPTH),
            ...refuseSymbol(d, at, SCAN_DEPTH),
            ...value,
            objectIs(SMALL_INTEGER),
            { op: "i32.eqz" },
            { op: "br_if", depth: SCAN_DEPTH },
            localGet(sum),
            ...value,
            objectAs(SMALL_INTEGER),
            { op: "integer.unbox" },
            { op: "f64.convert_i32_s" },
            { op: "f64.add" },
            localSet(sum),
          ]),
          localGet(sum),
          { op: "return" },
        ],
      },
      f64Const(Number.NaN),
    ],
  };
}
