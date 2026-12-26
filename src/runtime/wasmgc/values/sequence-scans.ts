// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8493) The scans over sequences, each with its definition: one element at a time.

import type { NeutralInstr, SequenceScan } from "../../../wasm/model/neutral-instructions.js";
import { counterLoopInstrs, i32Const, ifEmpty, increment, localGet, localSet, whileLoopInstrs } from "./emit-idioms.js";

/** The variables a scan's definition keeps its operands in, and those it counts with. */
type EqualLocals = Readonly<Record<"a" | "aStart" | "b" | "bStart" | "count" | "at", number>>;
type SearchLocals = Readonly<
  Record<"a" | "aStart" | "b" | "bStart" | "length" | "place" | "last" | "first" | "at", number>
>;
type FindLocals = Readonly<Record<"a" | "aStart" | "place" | "last" | "wanted", number>>;

const element = (type: number, sequence: number, start: number, ...offsets: number[]): NeutralInstr[] => [
  localGet(sequence),
  localGet(start),
  ...offsets.flatMap<NeutralInstr>((offset) => [localGet(offset), { op: "i32.add" }]),
  { op: "sequence.get_unsigned", type },
];
const operands = (...locals: number[]): NeutralInstr[] => [...locals].reverse().map(localSet);

/** `[a, aStart, b, bStart, count] -> [i32]`: whether the elements are the same. */
export function equal(type: number, { a, aStart, b, bStart, count, at }: EqualLocals): SequenceScan {
  const body: NeutralInstr[] = [
    ...operands(a, aStart, b, bStart, count),
    i32Const(0),
    localSet(at),
    ...counterLoopInstrs<NeutralInstr>({
      i: at,
      bound: [localGet(count)],
      body: [
        ...element(type, a, aStart, at),
        ...element(type, b, bStart, at),
        { op: "i32.ne" },
        { op: "br_if", depth: 1 },
      ],
    }),
    localGet(at),
    localGet(count),
    { op: "i32.eq" },
  ];
  return { op: "sequence.scan", scan: "equal", type, body };
}

/** How many places one pass of the loop looks at: the loop itself costs about as much as looking at a place does. */
const PLACES_PER_PASS = 4;

/** `atPlace` at each place from `place` to `last` where `wanted` stands in `a`, all counted from the beginning of `a`. */
function atEveryPlace(
  type: number,
  { a, place, last, wanted }: Readonly<Record<"a" | "place" | "last" | "wanted", number>>,
  atPlace: NeutralInstr[],
): NeutralInstr[] {
  const isWantedAt = (offset: number): NeutralInstr[] => [
    localGet(a),
    localGet(place),
    ...(offset === 0 ? [] : [i32Const(offset), { op: "i32.add" } as const]),
    { op: "sequence.get_unsigned", type },
    localGet(wanted),
    { op: "i32.eq" },
  ];
  // Leaves the block around it at the next such place, or the one around the loop behind `last`.
  const next: NeutralInstr[] = [
    ...whileLoopInstrs<NeutralInstr>([
      localGet(place),
      i32Const(PLACES_PER_PASS),
      { op: "i32.add" },
      localGet(last),
      { op: "i32.gt_s" },
      { op: "br_if", depth: 1 },
      ...Array.from({ length: PLACES_PER_PASS }, (_, offset) => [
        ...isWantedAt(offset),
        ifEmpty<NeutralInstr>([...(offset === 0 ? [] : increment(place, offset)), { op: "br", depth: 3 }]),
      ]).flat(),
      ...increment(place, PLACES_PER_PASS),
    ]),
    localGet(place),
    localGet(last),
    { op: "i32.gt_s" },
    { op: "br_if", depth: 2 },
    ...isWantedAt(0),
    { op: "br_if", depth: 0 },
    ...increment(place),
    { op: "br", depth: 1 },
  ];
  return whileLoopInstrs<NeutralInstr>([
    { op: "block", blockType: { kind: "empty" }, body: next },
    ...atPlace,
    ...increment(place),
  ]);
}

/** `[a, aStart, b, bStart, length, from, last] -> [i32]`: the first place where the elements of `b` stand in `a`, or -1. */
export function search(
  type: number,
  { a, aStart, b, bStart, length, place, last, first, at }: SearchLocals,
): SequenceScan {
  // `place` and `last` count from the beginning of `a` here, so reading an element adds nothing.
  const fromBeginning: NeutralInstr[] = [place, last].flatMap((local) => [
    localGet(local),
    localGet(aStart),
    { op: "i32.add" },
    localSet(local),
  ]);
  const giveBackIfHere: NeutralInstr[] = [
    i32Const(1),
    localSet(at),
    ...whileLoopInstrs<NeutralInstr>([
      localGet(place),
      localGet(aStart),
      { op: "i32.sub" },
      localGet(at),
      localGet(length),
      { op: "i32.ge_s" },
      { op: "br_if", depth: 4 },
      { op: "drop" },
      ...element(type, a, place, at),
      ...element(type, b, bStart, at),
      { op: "i32.ne" },
      { op: "br_if", depth: 1 },
      ...increment(at),
    ]),
  ];
  const body: NeutralInstr[] = [
    ...operands(a, aStart, b, bStart, length, place, last),
    ...fromBeginning,
    ...element(type, b, bStart),
    localSet(first),
    {
      op: "block",
      blockType: { kind: "val", type: { kind: "i32" } },
      body: [...atEveryPlace(type, { a, place, last, wanted: first }, giveBackIfHere), i32Const(-1)],
    },
  ];
  return { op: "sequence.scan", scan: "search", type, body };
}

/** (#9490) `[a, aStart, count, element] -> [i32]`: the first of `count` places where `element` stands in `a`, or -1. */
export function find(type: number, { a, aStart, place, last, wanted }: FindLocals): SequenceScan {
  const giveBack: NeutralInstr[] = [localGet(place), localGet(aStart), { op: "i32.sub" }, { op: "br", depth: 2 }];
  const body: NeutralInstr[] = [
    ...operands(a, aStart, last, wanted),
    localGet(aStart),
    localSet(place),
    // `last` holds the count until here.
    ...[aStart, last].map(localGet),
    { op: "i32.add" },
    i32Const(1),
    { op: "i32.sub" },
    localSet(last),
    {
      op: "block",
      blockType: { kind: "val", type: { kind: "i32" } },
      body: [...atEveryPlace(type, { a, place, last, wanted }, giveBack), i32Const(-1)],
    },
  ];
  return { op: "sequence.scan", scan: "find", type, body };
}
