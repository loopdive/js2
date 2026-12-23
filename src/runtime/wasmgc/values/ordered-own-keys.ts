// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { Instr, LocalDef } from "../../../wasm/model/instructions.js";
import type { BuiltinFunctionPropertyOperands } from "./builtin-function-property-bodies.js";
import {
  localGet as get,
  localSet as set,
  localTee as tee,
  i32Const as n,
  ifEmpty,
  whileLoopInstrs,
  localSlotTable,
} from "./emit-idioms.js";
import { scanLivePropertyEntries } from "./ordinary-object-storage-bodies.js";
import { PROP_ENTRY_FIELD } from "./object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";

type Order = Pick<
  BuiltinFunctionPropertyOperands,
  "vectorArrayTypeIdx" | "mapTypeIdx" | "entryTypeIdx" | "keyBefore" | "push"
>;
const nonnull = (id: number): Instr[] => [get(id), { op: "ref.as_non_null" }];
const inc = (id: number): Instr[] => [get(id), n(1), { op: "i32.add" }, set(id)];
const until = (i: number, end: number, body: Instr[]) =>
  whileLoopInstrs([get(i), get(end), { op: "i32.ge_u" }, { op: "br_if", depth: 1 }, ...body]);

/** Merge adjacent sorted runs. Taking the left entry on ties preserves map scan order.
 * All indices are bounded by the number of live entries, including the final short run. */
function mergeRuns(d: Order, a: Slots): Instr[] {
  const { source, target, total, width, left, right, middle, end, out } = a;
  const read = (index: number): Instr[] => [
    get(source),
    get(index),
    { op: "array.get", typeIdx: d.vectorArrayTypeIdx },
  ];
  const advance = (index: number): Instr[] => [
    get(target),
    get(out),
    ...read(index),
    { op: "array.set", typeIdx: d.vectorArrayTypeIdx },
    ...inc(index),
  ];
  const bound = (start: number): Instr[] => [
    get(start),
    get(width),
    { op: "i32.add" },
    get(total),
    get(width),
    get(total),
    get(start),
    { op: "i32.sub" },
    { op: "i32.lt_u" },
    { op: "select" },
  ];
  const compare: Instr[] = [
    ...read(right),
    { op: "any.convert_extern" },
    { op: "ref.cast", typeIdx: d.entryTypeIdx },
    ...read(left),
    { op: "any.convert_extern" },
    { op: "ref.cast", typeIdx: d.entryTypeIdx },
    { op: "call", funcIdx: d.keyBefore },
    ifEmpty(advance(right), advance(left)),
  ];
  const pair: Instr[] = [
    get(out),
    set(left),
    ...bound(left),
    tee(middle),
    set(right),
    ...bound(middle),
    set(end),
    ...until(out, end, [
      get(left),
      get(middle),
      { op: "i32.lt_u" },
      ifEmpty([get(right), get(end), { op: "i32.lt_u" }, ifEmpty(compare, advance(left))], advance(right)),
      ...inc(out),
    ]),
  ];
  return [
    n(1),
    set(width),
    ...until(width, total, [
      n(0),
      set(out),
      ...until(out, total, pair),
      get(source),
      get(target),
      set(source),
      set(target),
      get(width),
      get(total),
      get(width),
      { op: "i32.sub" },
      { op: "i32.ge_u" },
      { op: "br_if", depth: 1 },
      get(width),
      n(1),
      { op: "i32.shl" },
      set(width),
    ]),
  ];
}

function scratch(first: number, d: Order) {
  const map = (name: string): LocalDef => ({ name, type: { kind: "ref_null", typeIdx: d.vectorArrayTypeIdx } });
  const word = (name: string): LocalDef => ({ name, type: { kind: "i32" } });
  return localSlotTable(first, {
    source: map("source"),
    target: map("target"),
    capacity: word("capacity"),
    total: word("total"),
    width: word("width"),
    left: word("left"),
    right: word("right"),
    middle: word("middle"),
    end: word("end"),
    out: word("out"),
  });
}
type Slots = ReturnType<typeof scratch>["at"];

function orderedEntries(d: Order, a: Slots, scan: (body: Instr[]) => Instr[], append: Instr[]): Instr[] {
  const { source, target, total, out } = a;
  const allocate = (slot: number): Instr[] => [
    get(total),
    { op: "array.new_default", typeIdx: d.vectorArrayTypeIdx },
    set(slot),
  ];
  // Private vector storage keeps these writes distinct from mutations of a live property map.
  // Count first. A sparse map can have a large capacity after deletions.
  return [
    ...scan(inc(total)),
    ...allocate(source),
    ...allocate(target),
    ...scan([
      get(source),
      get(out),
      get(candidate),
      { op: "extern.convert_any" },
      { op: "array.set", typeIdx: d.vectorArrayTypeIdx },
      ...inc(out),
    ]),
    ...mergeRuns(d, a),
    n(0),
    set(out),
    ...until(out, total, [
      get(source),
      get(out),
      { op: "array.get", typeIdx: d.vectorArrayTypeIdx },
      { op: "any.convert_extern" },
      { op: "ref.cast", typeIdx: d.entryTypeIdx },
      set(candidate),
      ...append,
      ...inc(out),
    ]),
  ];
}

// The first six locals belong to both the virtual prefix and the stored-key walk.
const map = 1,
  previous = 2,
  candidate = 3,
  best = 4,
  cursor = 5,
  result = 6;
export function orderedOwnKeys(d: Order, first: number) {
  const { locals, at } = scratch(first, d);
  const scan = (body: Instr[]) =>
    scanLivePropertyEntries(
      { propMapTypeIdx: d.mapTypeIdx, propEntryTypeIdx: d.entryTypeIdx, tombstoneFlag: flags.tombstone },
      { map, cursor, capacity: at.capacity, entry: candidate },
      body,
    );
  const before = (left: number, right: number, missing: number): Instr[] => [
    get(missing),
    { op: "ref.is_null" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [n(1)],
      else: [...nonnull(left), ...nonnull(right), { op: "call", funcIdx: d.keyBefore }],
    },
  ];
  const emit = (entry: number): Instr[] => [
    get(result),
    ...nonnull(entry),
    { op: "struct.get", typeIdx: d.entryTypeIdx, fieldIdx: PROP_ENTRY_FIELD.key },
    { op: "extern.convert_any" },
    { op: "call", funcIdx: d.push },
    get(entry),
    set(previous),
  ];
  const next = () => before(previous, candidate, previous);
  const small = whileLoopInstrs([
    { op: "ref.null", typeIdx: d.entryTypeIdx },
    set(best),
    ...scan([...next(), ifEmpty([...before(candidate, best, best), ifEmpty([get(candidate), set(best)])])]),
    get(best),
    { op: "ref.is_null" },
    { op: "br_if", depth: 1 },
    ...emit(best),
  ]);
  const body: Instr[] = [
    ...nonnull(map),
    { op: "array.len" },
    tee(at.capacity),
    n(64),
    { op: "i32.lt_u" },
    ifEmpty(small, orderedEntries(d, at, scan, [...next(), ifEmpty(emit(candidate))])),
  ];
  return { locals, body };
}
