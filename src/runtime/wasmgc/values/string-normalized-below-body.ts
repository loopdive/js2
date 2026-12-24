// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  counterLoopInstrs,
  i32Const,
  i32Local,
  ifEmpty,
  inRangeInstrs,
  localGet,
  localSet,
  localSlotTable,
} from "./emit-idioms.js";
import { nativeStringBoundsInstrs } from "./string-layouts.js";
import type { StringScanBindings, StringScanDefinition } from "./string-scan.js";

/** The unified ideographs of the basic plane: no normalization form decomposes, composes or reorders one (UnicodeData.txt). */
const IDEOGRAPHS = [0x4e00, 0x9fff] as const;

/**
 * (#8903) `(string: externref, limit: i32) -> i32`: whether a string is known to be in a normalization form that changes
 * no code unit below `limit`: each of its code units is below it or a unified ideograph.
 */
export function buildStringNormalizedBelowDefinition({
  nativeStrTypeIdx,
  nativeStrDataTypeIdx,
  flatString,
}: StringScanBindings): StringScanDefinition {
  const LIMIT = 1;
  const { at, locals } = localSlotTable(2, {
    flat: { name: "flat", type: { kind: "ref", typeIdx: nativeStrTypeIdx } },
    data: { name: "data", type: { kind: "ref", typeIdx: nativeStrDataTypeIdx } },
    end: i32Local("end"),
    i: i32Local("i"),
  });
  const unit: NeutralInstr[] = [
    localGet(at.data),
    localGet(at.i),
    { op: "sequence.get_unsigned", type: nativeStrDataTypeIdx },
  ];
  const leaveAtUnknown: NeutralInstr[] = [
    ...unit,
    localGet(LIMIT),
    { op: "i32.ge_u" },
    ifEmpty([...inRangeInstrs(unit, ...IDEOGRAPHS), { op: "i32.eqz" }, ifEmpty([i32Const(0), { op: "return" }])]),
  ];
  return {
    locals,
    body: [
      ...flatString(),
      localSet(at.flat),
      ...nativeStringBoundsInstrs(nativeStrTypeIdx, at.flat, at.data, at.i, at.end),
      ...counterLoopInstrs({ i: at.i, bound: [localGet(at.end)], body: leaveAtUnknown }),
      i32Const(1),
    ],
  };
}
