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
  "vectorArrayTypeIdx" | "mapTypeIdx" | "entryTypeIdx" | "keyBefore" | "push" | "propertySymbolType" | "arrayIndex"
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
    span: word("span"),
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

/** How many key numbers per stored key an array over them may have beside those the walk over the table outweighs. */
const NUMBERS_PER_KEY = 4;

/** What the object says about its keys: how many it holds, and how many numbers it gave to keys. */
interface KeyCounts {
  readonly held: NeutralInstr[];
  readonly numbers: NeutralInstr[];
}

/**
 * (#9153) Each stored key has the number it was created by, below `span`. Names come in that order, so an array over
 * the numbers has them sorted. Array indices and Symbols have their own order, and an object that kept few of the many
 * keys it was given has few names among many numbers: those branch out of the block this is the body of.
 */
function entriesByNumber(
  d: Order,
  a: Slots,
  held: NeutralInstr[],
  scan: (body: NeutralInstr[]) => NeutralInstr[],
  emit: NeutralInstr[],
): NeutralInstr[] {
  const { source, capacity, out, span } = a;
  const field = (index: number): NeutralInstr[] => [
    ...nonnull(candidate),
    { op: "record.get", type: d.entryTypeIdx, field: index },
  ];
  // Out of the scan's two tests, its loop and its block.
  const unsortedHere: NeutralInstr = { op: "br_if", depth: 4 };
  return [
    get(span),
    ...held,
    n(NUMBERS_PER_KEY),
    { op: "i32.mul" },
    get(capacity),
    { op: "i32.add" },
    { op: "i32.gt_u" },
    { op: "br_if", depth: 0 },
    get(span),
    { op: "sequence.new_default", type: d.vectorArrayTypeIdx },
    set(source),
    ...scan([
      ...field(PROP_ENTRY_FIELD.key),
      { op: "object.is", type: d.propertySymbolType },
      unsortedHere,
      ...field(PROP_ENTRY_FIELD.key),
      { op: "value.from_object" },
      { op: "call", funcIdx: d.arrayIndex },
      { op: "i64.const", value: 0n },
      { op: "i64.ge_s" },
      unsortedHere,
      get(source),
      ...field(PROP_ENTRY_FIELD.seq),
      get(candidate),
      { op: "value.from_object" },
      { op: "sequence.set", type: d.vectorArrayTypeIdx },
    ]),
    ...until(out, span, [
      get(source),
      get(out),
      { op: "sequence.get", type: d.vectorArrayTypeIdx },
      { op: "value.to_object" },
      { op: "object.as", type: d.entryTypeIdx, nullable: true },
      tee(candidate),
      { op: "object.is_null" },
      { op: "i32.eqz" },
      ifEmpty(emit),
      ...inc(out),
    ]),
  ];
}

// The first five locals belong to both the virtual prefix and the stored-key walk.
const map = 1,
  previous = 2,
  candidate = 3,
  cursor = 4,
  result = 5;
export function orderedOwnKeys(d: Order, first: number, counts: KeyCounts) {
  const { locals, at } = scratch(first, d);
  const scan = (body: NeutralInstr[]) =>
    scanLivePropertyEntries(
      { propMapTypeIdx: d.mapTypeIdx, propEntryTypeIdx: d.entryTypeIdx, tombstoneFlag: flags.tombstone },
      { map, cursor, capacity: at.capacity, entry: candidate },
      body,
    );
  const emit: NeutralInstr[] = [
    get(result),
    ...nonnull(candidate),
    { op: "record.get", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.key },
    { op: "value.from_object" },
    { op: "call", funcIdx: d.push },
  ];
  const isAfterPrevious: NeutralInstr[] = [
    get(previous),
    { op: "object.is_null" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [n(1)],
      else: [...nonnull(previous), ...nonnull(candidate), { op: "call", funcIdx: d.keyBefore }],
    },
  ];
  const sorted = orderedEntries(d, at, scan, [...isAfterPrevious, ifEmpty([...emit, get(candidate), set(previous)])]);
  const body: NeutralInstr[] = [
    ...nonnull(map),
    { op: "sequence.length" },
    set(at.capacity),
    ...counts.numbers,
    set(at.span),
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "block",
          blockType: { kind: "empty" },
          body: [...entriesByNumber(d, at, counts.held, scan, emit), { op: "br", depth: 1 }],
        },
        ...sorted,
      ],
    },
  ];
  return { locals, body };
}
