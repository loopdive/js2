// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import { i32Local, ifEmpty, localGet, localSlotTable } from "./emit-idioms.js";
import { nativeStringBoundsInstrs } from "./string-layouts.js";
import type { StringScanBindings, StringScanDefinition } from "./string-scan.js";

/**
 * (#9164, #9723) `(string: externref, form: i32) -> externref`: the string itself where it is known to be in the form,
 * else its code units normalized. Both functions take `(data, start, end, form)`.
 */
export function buildStringNormalizeDefinition(
  { nativeStrTypeIdx, nativeStrDataTypeIdx, flatString }: StringScanBindings,
  isNormalized: FuncHandle,
  normalized: FuncHandle,
): StringScanDefinition {
  const FORM = 1;
  const { at, locals } = localSlotTable(2, {
    flat: { name: "flat", type: { kind: "ref", typeIdx: nativeStrTypeIdx } },
    data: { name: "data", type: { kind: "ref", typeIdx: nativeStrDataTypeIdx } },
    start: i32Local("start"),
    end: i32Local("end"),
  });
  const units = [localGet(at.data), localGet(at.start), localGet(at.end), localGet(FORM)];
  return {
    locals,
    body: [
      ...flatString(),
      { op: "local.set", index: at.flat },
      ...nativeStringBoundsInstrs(nativeStrTypeIdx, at.flat, at.data, at.start, at.end),
      ...units,
      { op: "call", funcIdx: isNormalized },
      ifEmpty([localGet(0), { op: "return" }]),
      ...units,
      { op: "call", funcIdx: normalized },
    ],
  };
}
