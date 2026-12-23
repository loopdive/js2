// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8493) The scans over character sequences, each with its definition: one element at a time.

import type { NeutralInstr, SequenceScan } from "../../../wasm/model/neutral-instructions.js";
import { counterLoopInstrs, i32Const, localGet, localSet, whileLoopInstrs } from "./emit-idioms.js";

/** The variables a scan's definition keeps its operands in, and those it counts with. */
type EqualLocals = Readonly<Record<"a" | "aStart" | "b" | "bStart" | "count" | "at", number>>;
type SearchLocals = Readonly<
  Record<"a" | "aStart" | "b" | "bStart" | "length" | "place" | "last" | "first" | "at", number>
>;

const element = (type: number, sequence: number, start: number, ...offsets: number[]): NeutralInstr[] => [
  localGet(sequence),
  localGet(start),
  ...offsets.flatMap<NeutralInstr>((offset) => [localGet(offset), { op: "i32.add" }]),
  { op: "sequence.get_unsigned", type },
];
const increment = (local: number): NeutralInstr[] => [localGet(local), i32Const(1), { op: "i32.add" }, localSet(local)];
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

/** `[a, aStart, b, bStart, length, from, last] -> [i32]`: the first place where the elements of `b` stand in `a`, or -1. */
export function search(
  type: number,
  { a, aStart, b, bStart, length, place, last, first, at }: SearchLocals,
): SequenceScan {
  // Most places fail at the first element, so the inner loop starts only behind it.
  const giveBackIfHere: NeutralInstr[] = [
    i32Const(1),
    localSet(at),
    ...whileLoopInstrs<NeutralInstr>([
      localGet(place),
      localGet(at),
      localGet(length),
      { op: "i32.ge_s" },
      { op: "br_if", depth: 5 },
      { op: "drop" },
      ...element(type, a, aStart, place, at),
      ...element(type, b, bStart, at),
      { op: "i32.ne" },
      { op: "br_if", depth: 1 },
      ...increment(at),
    ]),
  ];
  const everyPlace = whileLoopInstrs<NeutralInstr>([
    localGet(place),
    localGet(last),
    { op: "i32.gt_s" },
    { op: "br_if", depth: 1 },
    ...element(type, a, aStart, place),
    localGet(first),
    { op: "i32.eq" },
    { op: "if", blockType: { kind: "empty" }, then: giveBackIfHere },
    ...increment(place),
  ]);
  const body: NeutralInstr[] = [
    ...operands(a, aStart, b, bStart, length, place, last),
    ...element(type, b, bStart),
    localSet(first),
    { op: "block", blockType: { kind: "val", type: { kind: "i32" } }, body: [...everyPlace, i32Const(-1)] },
  ];
  return { op: "sequence.scan", scan: "search", type, body };
}
