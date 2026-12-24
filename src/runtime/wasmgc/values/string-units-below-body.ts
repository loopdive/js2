// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { counterLoopInstrs, i32Const, i32Local, ifEmpty, localGet, localSet, localSlotTable } from "./emit-idioms.js";
import { nativeStringBoundsInstrs } from "./string-layouts.js";
import type { StringScanBindings, StringScanDefinition } from "./string-scan.js";

/** (#8903) `(string: externref, limit: i32) -> i32`: whether every code unit of the string is below `limit`. */
export function buildStringUnitsBelowDefinition({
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
  const leaveAtLimit: NeutralInstr[] = [
    localGet(at.data),
    localGet(at.i),
    { op: "sequence.get_unsigned", type: nativeStrDataTypeIdx },
    localGet(LIMIT),
    { op: "i32.ge_u" },
    ifEmpty([i32Const(0), { op: "return" }]),
  ];
  return {
    locals,
    body: [
      ...flatString(),
      localSet(at.flat),
      ...nativeStringBoundsInstrs(nativeStrTypeIdx, at.flat, at.data, at.i, at.end),
      ...counterLoopInstrs({ i: at.i, bound: [localGet(at.end)], body: leaveAtLimit }),
      i32Const(1),
    ],
  };
}
