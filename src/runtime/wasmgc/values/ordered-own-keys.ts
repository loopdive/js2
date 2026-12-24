// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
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
const nonnull = (id: number): NeutralInstr[] => [get(id), { op: "object.non_null" }];
const inc = (id: number): NeutralInstr[] => [get(id), n(1), { op: "i32.add" }, set(id)];
const until = (i: number, end: number, body: NeutralInstr[]): NeutralInstr[] =>
  whileLoopInstrs<NeutralInstr>([get(i), get(end), { op: "i32.ge_u" }, { op: "br_if", depth: 1 }, ...body]);

/** Merge adjacent sorted runs. Taking the left entry on ties preserves map scan order.
 * All indices are bounded by the number of live entries, including the final short run. */
function mergeRuns(d: Order, a: Slots): NeutralInstr[] {
  const { source, target, total, width, left, right, middle, end, out } = a;
  const read = (index: number): NeutralInstr[] => [
    get(source),
    get(index),
    { op: "sequence.get", type: d.vectorArrayTypeIdx },
  ];
  const advance = (index: number): NeutralInstr[] => [
    get(target),
    get(out),
    ...read(index),
    { op: "sequence.set", type: d.vectorArrayTypeIdx },
    ...inc(index),
  ];
  const bound = (start: number): NeutralInstr[] => [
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
  const compare: NeutralInstr[] = [
    ...read(right),
    { op: "value.to_object" },
    { op: "object.as", type: d.entryTypeIdx },
    ...read(left),
    { op: "value.to_object" },
    { op: "object.as", type: d.entryTypeIdx },
    { op: "call", funcIdx: d.keyBefore },
    ifEmpty(advance(right), advance(left)),
  ];
  const pair: NeutralInstr[] = [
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
      ifEmpty<NeutralInstr>(
        [get(right), get(end), { op: "i32.lt_u" }, ifEmpty(compare, advance(left))],
        advance(right),
      ),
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

function orderedEntries(
  d: Order,
  a: Slots,
  scan: (body: NeutralInstr[]) => NeutralInstr[],
  append: NeutralInstr[],
): NeutralInstr[] {
  const { source, target, total, out } = a;
  const allocate = (slot: number): NeutralInstr[] => [
    get(total),
    { op: "sequence.new_default", type: d.vectorArrayTypeIdx },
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
      { op: "value.from_object" },
      { op: "sequence.set", type: d.vectorArrayTypeIdx },
      ...inc(out),
    ]),
    ...mergeRuns(d, a),
    n(0),
    set(out),
    ...until(out, total, [
      get(source),
      get(out),
      { op: "sequence.get", type: d.vectorArrayTypeIdx },
      { op: "value.to_object" },
      { op: "object.as", type: d.entryTypeIdx },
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
  const scan = (body: NeutralInstr[]) =>
    scanLivePropertyEntries(
      { propMapTypeIdx: d.mapTypeIdx, propEntryTypeIdx: d.entryTypeIdx, tombstoneFlag: flags.tombstone },
      { map, cursor, capacity: at.capacity, entry: candidate },
      body,
    );
  const before = (left: number, right: number, missing: number): NeutralInstr[] => [
    get(missing),
    { op: "object.is_null" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [n(1)],
      else: [...nonnull(left), ...nonnull(right), { op: "call", funcIdx: d.keyBefore }],
    },
  ];
  const emit = (entry: number): NeutralInstr[] => [
    get(result),
    ...nonnull(entry),
    { op: "record.get", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.key },
    { op: "value.from_object" },
    { op: "call", funcIdx: d.push },
    get(entry),
    set(previous),
  ];
  const next = () => before(previous, candidate, previous);
  const small: NeutralInstr[] = whileLoopInstrs<NeutralInstr>([
    { op: "object.null", type: d.entryTypeIdx },
    set(best),
    ...scan([...next(), ifEmpty([...before(candidate, best, best), ifEmpty([get(candidate), set(best)])])]),
    get(best),
    { op: "object.is_null" },
    { op: "br_if", depth: 1 },
    ...emit(best),
  ]);
  const body: NeutralInstr[] = [
    ...nonnull(map),
    { op: "sequence.length" },
    tee(at.capacity),
    n(64),
    { op: "i32.lt_u" },
    ifEmpty<NeutralInstr>(small, orderedEntries(d, at, scan, [...next(), ifEmpty(emit(candidate))])),
  ];
  return { locals, body };
}
