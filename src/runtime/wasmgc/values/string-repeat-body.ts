// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Instr, LocalDef } from "../../../wasm/model/instructions.js";
import { castFlatReads, flatStringParams } from "./string-flat-params.js";
import type { NativeStringLayout } from "./string-layouts.js";

/**
 * (#8055) §22.1.3.18 steps 6–7: `count` copies of a native string, one flat string. The caller has validated `count`
 * (a non-negative integer) and the result length (within the native string limit), so the body only builds: one copy
 * of the source, then doubling copies of the already written prefix.
 */
export function buildStringRepeatDefinition(
  layout: Pick<NativeStringLayout, "nativeStrTypeIdx" | "nativeStrDataTypeIdx" | "anyStrTypeIdx">,
  flattenHandle: number,
): { locals: LocalDef[]; body: Instr[] } {
  const { nativeStrTypeIdx: flat, nativeStrDataTypeIdx: dataType } = layout;
  const params = flatStringParams(
    flat,
    flattenHandle,
    ["source"],
    {
      params: ["source", "count"],
      locals: [
        { name: "total", type: { kind: "i32" } },
        { name: "filled", type: { kind: "i32" } },
        { name: "data", type: { kind: "ref", typeIdx: dataType } },
      ],
    },
    layout.anyStrTypeIdx,
  );
  const s = params.sources[0]!;
  const { count, total, filled, data } = params.slots;
  const get = (index: number): Instr => ({ op: "local.get", index });
  /** min(a, b) of two i32 locals' values pushed by `a` and `b`. */
  const min = (a: Instr[], b: Instr[]): Instr[] => [...a, ...b, ...a, ...b, { op: "i32.lt_s" }, { op: "select" }];
  const copy: Instr = { op: "array.copy", dstTypeIdx: dataType, srcTypeIdx: dataType };
  const body: Instr[] = [
    get(s),
    { op: "struct.get", typeIdx: flat, fieldIdx: 0 },
    get(count),
    { op: "i32.mul" },
    { op: "local.tee", index: total },
    { op: "array.new_default", typeIdx: dataType },
    { op: "local.set", index: data },
    // The first copy: the source itself, none where the count is 0.
    get(data),
    { op: "i32.const", value: 0 },
    get(s),
    { op: "struct.get", typeIdx: flat, fieldIdx: 2 },
    get(s),
    { op: "struct.get", typeIdx: flat, fieldIdx: 1 },
    ...min([get(s), { op: "struct.get", typeIdx: flat, fieldIdx: 0 }], [get(total)]),
    { op: "local.tee", index: filled },
    copy,
    // Then the written prefix doubles until it fills the result.
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            get(filled),
            get(total),
            { op: "i32.ge_s" },
            { op: "br_if", depth: 1 },
            get(data),
            get(filled),
            get(data),
            { op: "i32.const", value: 0 },
            ...min([get(filled)], [get(total), get(filled), { op: "i32.sub" }]),
            copy,
            get(filled),
            get(filled),
            { op: "i32.add" },
            { op: "local.set", index: filled },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
    get(total),
    { op: "i32.const", value: 0 },
    get(data),
    { op: "struct.new", typeIdx: flat },
    { op: "extern.convert_any" },
  ];
  return { locals: params.locals, body: [...params.preamble, ...castFlatReads(body, flat)] };
}
