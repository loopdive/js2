// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { FuncHandle, Instr, LocalDef } from "../../../wasm/model/instructions.js";
import { I31_HEAP_TYPE } from "./prototype-receiver-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import {
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
} from "./ordinary-object-descriptor-common.js";

const get = (index: number): Instr => ({ op: "local.get", index });
const tee = (index: number): Instr => ({ op: "local.tee", index });
const n = (value: number): Instr => ({ op: "i32.const", value });
const miss: Instr = { op: "br_if", depth: 0 };

type Operands = Pick<
  BuiltinFunctionPrototypeOperands,
  "state" | "objectTypeIdx" | "entryTypeIdx" | "findOrdinary" | "lengthKey"
>;

/** Read this.member[this.member.length - 1] without running lookups that can invoke source code. */
export function buildArrayTailRead(d: Operands, indexKey: FuncHandle): { locals: LocalDef[]; body: Instr[] } {
  const [value, object, entry, length] = [2, 3, 4, 5];
  const objectField = (fieldIdx: number): Instr => ({ op: "struct.get", typeIdx: d.objectTypeIdx, fieldIdx });
  const entryField = (fieldIdx: number): Instr => ({ op: "struct.get", typeIdx: d.entryTypeIdx, fieldIdx });
  const objectGuard: Instr[] = [
    tee(value),
    { op: "ref.test", typeIdx: d.objectTypeIdx },
    { op: "i32.eqz" },
    miss,
    get(value),
    { op: "ref.cast", typeIdx: d.objectTypeIdx },
    tee(object),
    objectField(OBJECT_FIELD.flags),
  ];
  const ownData = (key: readonly Instr[]): Instr[] => [
    get(object),
    { op: "ref.as_non_null" },
    ...key,
    { op: "call", funcIdx: d.findOrdinary },
    tee(entry),
    { op: "ref.is_null" },
    miss,
    ...maskOwnDataEntryFlags(d.entryTypeIdx, entry),
    miss,
    get(entry),
    entryField(PROP_ENTRY_FIELD.value),
  ];
  return {
    locals: [
      { name: "value", type: { kind: "anyref" } },
      { name: "object", type: { kind: "ref_null", typeIdx: d.objectTypeIdx } },
      { name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
      { name: "length", type: { kind: "i32" } },
    ],
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          { op: "global.get", index: d.state },
          n(2),
          { op: "i32.ne" },
          miss,
          get(0),
          { op: "any.convert_extern" },
          ...objectGuard,
          miss,
          ...ownData([get(1)]),
          ...objectGuard,
          n(flags.arrayExotic),
          { op: "i32.and" },
          { op: "i32.eqz" },
          miss,
          ...ownData(d.lengthKey),
          tee(value),
          { op: "ref.test", typeIdx: I31_HEAP_TYPE },
          { op: "i32.eqz" },
          miss,
          get(value),
          { op: "ref.cast", typeIdx: I31_HEAP_TYPE },
          { op: "i31.get_s" },
          tee(length),
          n(0),
          { op: "i32.le_s" },
          miss,
          ...ownData([get(length), n(1), { op: "i32.sub" }, { op: "call", funcIdx: indexKey }]),
          // A JS null is also a miss. Nothing observed so far needs to be replayed.
          { op: "extern.convert_any" },
          { op: "return" },
        ],
      },
      { op: "ref.null.extern" },
    ],
  };
}
