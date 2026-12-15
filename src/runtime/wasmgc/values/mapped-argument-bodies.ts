// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle, Instr, TypeHandle } from "../../../wasm/model/instructions.js";
import { PROP_ENTRY_FIELD as field } from "./object-layouts.js";
import type { SourceObjectDefinition } from "./source-object-bodies.js";

const get = (index: number): Instr => ({ op: "local.get", index });
const empty = { kind: "empty" } as const;
const nil = (): Instr => ({ op: "ref.null", typeIdx: -18 });
const read = (typeIdx: TypeHandle, fieldIdx: number): Instr => ({ op: "struct.get", typeIdx, fieldIdx });
const write = (typeIdx: TypeHandle, fieldIdx: number): Instr => ({ op: "struct.set", typeIdx, fieldIdx });

/**
 * A private parameter cell references the public index's data descriptor while attached.
 * Prepared table growth relocates live entries by identity. The public data descriptor's unused getter slot holds
 * the reverse link; it can never be confused with a JS getter, since a raw property entry is not a JS value.
 * The detached cell owns just the last value. Neither cell retains the arguments receiver or its other indices.
 */
export function bindArgumentDefinition(
  object: TypeHandle,
  entry: TypeHandle,
  find: FuncHandle,
): SourceObjectDefinition {
  return {
    locals: [
      { name: "index-entry", type: { kind: "ref_null", typeIdx: entry } },
      { name: "binding-cell", type: { kind: "ref_null", typeIdx: entry } },
    ],
    body: [
      get(0),
      { op: "any.convert_extern" },
      { op: "ref.cast", typeIdx: object },
      get(1),
      { op: "call", funcIdx: find },
      { op: "local.set", index: 3 },
      { op: "ref.null.eq" },
      get(3),
      { op: "ref.is_null" },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "anyref" } },
        then: [get(2), { op: "any.convert_extern" }],
        else: [nil()],
      },
      { op: "i32.const", value: 0 },
      { op: "i32.const", value: 0 },
      get(3),
      nil(),
      { op: "struct.new", typeIdx: entry },
      { op: "local.set", index: 4 },
      get(3),
      { op: "ref.is_null" },
      { op: "i32.eqz" },
      { op: "if", blockType: empty, then: [get(3), get(4), write(entry, field.get)] },
      get(4),
      { op: "extern.convert_any" },
    ],
  };
}

/** Formal reads/writes target the live index, or the private cell after detachment. */
export function argumentCellAccessDefinition(entry: TypeHandle, store: boolean): SourceObjectDefinition {
  const local = store ? 2 : 1;
  return {
    locals: [{ name: "binding-cell", type: { kind: "ref_null", typeIdx: entry } }],
    body: [
      get(0),
      { op: "any.convert_extern" },
      { op: "ref.cast", typeIdx: entry },
      { op: "local.tee", index: local },
      read(entry, field.get),
      { op: "ref.is_null" },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "ref", typeIdx: entry } },
        then: [get(local), { op: "ref.as_non_null" }],
        else: [get(local), read(entry, field.get), { op: "ref.cast", typeIdx: entry }],
      },
      ...(store
        ? [get(1), { op: "any.convert_extern" } as Instr, write(entry, field.value)]
        : [read(entry, field.value), { op: "extern.convert_any" } as Instr]),
    ],
  };
}

/** Snapshot a successful descriptor transition and break both links. Ordinary descriptors never have an entry as getter. */
export function detachMappedArgument(entry: TypeHandle, local: number): Instr[] {
  const cell = () => [get(local), read(entry, field.get), { op: "ref.cast", typeIdx: entry } as Instr];
  return [
    get(local),
    read(entry, field.get),
    { op: "ref.test", typeIdx: entry },
    {
      op: "if",
      blockType: empty,
      then: [
        ...cell(),
        get(local),
        read(entry, field.value),
        write(entry, field.value),
        ...cell(),
        nil(),
        write(entry, field.get),
        get(local),
        nil(),
        write(entry, field.get),
      ],
    },
  ];
}
