// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { FuncHandle, Instr, LocalDef } from "../../../wasm/model/instructions.js";
import { I31_HEAP_TYPE } from "./prototype-receiver-bodies.js";
import { BUILTIN_FIXED_FLAG, BUILTIN_IDENTITY_ONLY_FLAG } from "./builtin-function-layouts.js";
import { tombstoneOwnEntry } from "./builtin-function-property-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import {
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
} from "./ordinary-object-descriptor-common.js";

const get = (index: number): Instr => ({ op: "local.get", index });
const set = (index: number): Instr => ({ op: "local.set", index });
const tee = (index: number): Instr => ({ op: "local.tee", index });
const n = (value: number): Instr => ({ op: "i32.const", value });
const miss: Instr = { op: "br_if", depth: 0 };

type Operands = Pick<
  BuiltinFunctionPrototypeOperands,
  "state" | "objectTypeIdx" | "entryTypeIdx" | "findOrdinary" | "lengthKey"
>;

/** Read the own tail, or pop it after proving that both mutations can complete. */
export function buildArrayTail(
  d: Operands,
  indexKey: FuncHandle,
  mode: "read" | "pop",
): { locals: LocalDef[]; body: Instr[] } {
  const popping = mode === "pop";
  const first = popping ? 1 : 2;
  const [value, object, entry, length, lengthEntry] = [first, first + 1, first + 2, first + 3, first + 4];
  const index = [get(length), n(1), { op: "i32.sub" }] satisfies Instr[];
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
  const ownData = (key: readonly Instr[], writable = false): Instr[] => [
    get(object),
    { op: "ref.as_non_null" },
    ...key,
    { op: "call", funcIdx: d.findOrdinary },
    tee(entry),
    { op: "ref.is_null" },
    miss,
    ...maskOwnDataEntryFlags(d.entryTypeIdx, entry, writable),
    ...(writable ? [n(flags.writable), { op: "i32.ne" } as const] : []),
    miss,
    get(entry),
    entryField(PROP_ENTRY_FIELD.value),
  ];
  const finishPop: Instr[] = popping
    ? [
        tee(value),
        { op: "ref.is_null" },
        miss,
        get(entry),
        entryField(PROP_ENTRY_FIELD.flags),
        n(flags.configurable),
        { op: "i32.and" },
        { op: "i32.eqz" },
        miss,
        // The old length already bounds every live index. Deleting its last entry
        // leaves no other index that shrinking by one has to visit.
        ...tombstoneOwnEntry(d, object, entry),
        get(lengthEntry),
        ...index,
        { op: "ref.i31" },
        { op: "struct.set", typeIdx: d.entryTypeIdx, fieldIdx: PROP_ENTRY_FIELD.value },
        get(value),
      ]
    : [];
  return {
    locals: [
      { name: "value", type: { kind: "anyref" } },
      { name: "object", type: { kind: "ref_null", typeIdx: d.objectTypeIdx } },
      { name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
      { name: "length", type: { kind: "i32" } },
      ...(popping ? [{ name: "lengthEntry", type: { kind: "ref_null" as const, typeIdx: d.entryTypeIdx } }] : []),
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
          ...(popping
            ? [
                n(flags.sealed | BUILTIN_FIXED_FLAG | BUILTIN_IDENTITY_ONLY_FLAG),
                { op: "i32.and" } as const,
                miss,
                get(object),
                objectField(OBJECT_FIELD.flags),
              ]
            : [miss, ...ownData([get(1)]), ...objectGuard]),
          n(flags.arrayExotic),
          { op: "i32.and" },
          { op: "i32.eqz" },
          miss,
          ...ownData(d.lengthKey, popping),
          ...(popping ? [get(entry), set(lengthEntry)] : []),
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
          ...ownData([...index, { op: "call", funcIdx: indexKey }]),
          ...finishPop,
          // A null value signals a miss; the pop arm checks it before mutating.
          { op: "extern.convert_any" },
          { op: "return" },
        ],
      },
      { op: "ref.null.extern" },
    ],
  };
}
