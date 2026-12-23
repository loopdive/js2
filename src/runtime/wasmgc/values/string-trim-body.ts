// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle, Instr, LocalDef } from "../../../wasm/model/instructions.js";
import type { NativeStringLayout } from "./string-layouts.js";
import { neutralToGc } from "../../../wasm/physical/neutral-to-gc.js";
import { flattenStringParam } from "./string-flatten-bodies.js";
import type { trimStringBounds } from "./string-whitespace.js";

/** Trim a primitive AnyString at the ends `narrow` moves; the answer is a view into its flattened UTF-16 data. */
export function buildStringTrimDefinition(
  layout: NativeStringLayout,
  flatten: FuncHandle,
  narrow: typeof trimStringBounds,
): { locals: LocalDef[]; body: Instr[] } {
  const flat = layout.nativeStrTypeIdx,
    dataType = layout.nativeStrDataTypeIdx;
  const data = 2,
    start = 3,
    end = 4,
    code = 5;
  return {
    locals: [
      { name: "flat", type: { kind: "ref", typeIdx: flat } },
      { name: "data", type: { kind: "ref", typeIdx: dataType } },
      { name: "start", type: { kind: "i32" } },
      { name: "end", type: { kind: "i32" } },
      { name: "code", type: { kind: "i32" } },
    ],
    body: [
      ...neutralToGc(flattenStringParam(layout.anyStrTypeIdx, flatten)),
      { op: "local.set", index: 1 },
      { op: "local.get", index: 1 },
      { op: "struct.get", typeIdx: flat, fieldIdx: 2 },
      { op: "local.set", index: data },
      { op: "local.get", index: 1 },
      { op: "struct.get", typeIdx: flat, fieldIdx: 1 },
      { op: "local.tee", index: start },
      { op: "local.get", index: 1 },
      { op: "struct.get", typeIdx: flat, fieldIdx: 0 },
      { op: "i32.add" },
      { op: "local.set", index: end },
      ...narrow(dataType, data, start, end, code),
      { op: "local.get", index: end },
      { op: "local.get", index: start },
      { op: "i32.sub" },
      { op: "local.get", index: start },
      { op: "local.get", index: data },
      { op: "struct.new", typeIdx: flat },
      { op: "extern.convert_any" },
    ],
  };
}
