// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// A string that is split by the same separator again and again, such as a literal in a loop, keeps its pieces. Every
// result is still an array of its own; only the pieces, which nobody can change, are shared.
//
// The first split notes the separator in the string, the second one by the same separator keeps the pieces, and from
// then on they are copied. Only a hashed string has room for that, and with it the pieces go when the string does. They
// are hashed strings as well, so the pieces of a kept piece are kept in turn.
//
// Both fields are written once and never replaced. A string that is split by other separators as well would otherwise
// pay for new pieces with each change, and linear memory keeps whatever a lasting string ever referred to.

import type { LocalDef } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { DenseArrayTypes } from "./dense-array-bodies.js";
import {
  counterLoopInstrs,
  i32Const,
  i32Local,
  ifEmpty,
  inRangeInstrs,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  nullableRef,
  objectAs,
  objectIs,
  recordGet,
  recordSet,
} from "./emit-idioms.js";
import { wrapNativeWtf16String } from "./string-literal-bodies.js";
import {
  flatStringField,
  HASHED_STRING_CACHE_ENTRY_FIELD,
  HASHED_STRING_CACHE_OWNER_FIELD,
  NATIVE_STR_FIELD_DATA,
  NATIVE_STR_FIELD_LEN,
  NATIVE_STR_FIELD_OFF,
  type NativeStringLayout,
} from "./string-layouts.js";

/** More pieces than this are not kept. A kept piece takes about 40 bytes besides its text, which it shares. */
const MOST_PIECES = 100;

/** The locals of the split that the memo shares: the flat strings, the most pieces wanted, and the pieces with their count. */
type SplitLocals = Readonly<Record<"subject" | "separator" | "limit" | "count" | "elements", number>>;

export interface SplitMemo {
  readonly locals: LocalDef[];
  /** Answers with a copy of the kept pieces, by way of `finish`, or notes the separator. */
  readonly recall: NeutralInstr[];
  /** Keeps the pieces, all of them, of a string that `recall` has seen before. */
  readonly remember: NeutralInstr[];
}

export function splitMemo(
  strings: NativeStringLayout,
  arrays: DenseArrayTypes,
  split: SplitLocals,
  firstLocal: number,
  finish: readonly NeutralInstr[],
): SplitMemo {
  const { hashedStrTypeIdx: hashed, nativeStrTypeIdx: flat } = strings;
  const { at, locals } = localSlotTable(firstLocal, {
    again: i32Local("split-before"),
    noted: { name: "noted-separator", type: { kind: "eqref" } },
    kept: { name: "kept-pieces", type: nullableRef(arrays.elementsTypeIdx) },
    index: i32Local("piece-index"),
    piece: { name: "piece", type: { kind: "ref", typeIdx: flat } },
  });
  const subject: NeutralInstr[] = [get(split.subject), objectAs(hashed)];
  const noteSeparator: NeutralInstr[] = [
    ...subject,
    get(split.separator),
    recordSet(hashed, HASHED_STRING_CACHE_OWNER_FIELD),
  ];
  const usePieces: NeutralInstr[] = [
    ...subject,
    recordGet(hashed, HASHED_STRING_CACHE_ENTRY_FIELD),
    { op: "object.as", type: arrays.elementsTypeIdx, nullable: true },
    tee(at.kept),
    { op: "object.is_null" },
    ifEmpty<NeutralInstr>(
      [i32Const(1), set(at.again)],
      [...copyPieces(arrays.elementsTypeIdx, split, at.kept), ...finish],
    ),
  ];
  return {
    locals,
    recall: [
      get(split.subject),
      objectIs(hashed),
      ifEmpty<NeutralInstr>([
        ...subject,
        recordGet(hashed, HASHED_STRING_CACHE_OWNER_FIELD),
        { op: "object.as", type: COMPARABLE_OBJECT, nullable: true },
        tee(at.noted),
        get(split.separator),
        { op: "object.same" },
        ifEmpty<NeutralInstr>(usePieces, [get(at.noted), { op: "object.is_null" }, ifEmpty(noteSeparator)]),
      ]),
    ],
    remember: [
      get(at.again),
      // The only piece is a copy of the string. Kept, it could keep one in turn, and so on.
      ...inRangeInstrs([get(split.count)], 2, MOST_PIECES),
      { op: "i32.and" },
      ifEmpty<NeutralInstr>([
        ...hashedPieces(strings, arrays.elementsTypeIdx, split, at),
        ...subject,
        get(at.kept),
        recordSet(hashed, HASHED_STRING_CACHE_ENTRY_FIELD),
      ]),
    ],
  };
}

/** `elements` and `count` become a copy of the kept pieces, of at most `limit` of them. */
function copyPieces(sequence: number, { limit, count, elements }: SplitLocals, kept: number): NeutralInstr[] {
  return [
    get(kept),
    { op: "sequence.length" },
    tee(count),
    get(limit),
    get(count),
    get(limit),
    { op: "i32.lt_u" },
    { op: "select" },
    tee(count),
    { op: "sequence.new_default", type: sequence },
    tee(elements),
    i32Const(0),
    get(kept),
    i32Const(0),
    get(count),
    { op: "sequence.copy", to: sequence, from: sequence },
  ];
}

/** `kept` becomes a sequence with a hashed string for each piece. */
function hashedPieces(
  strings: NativeStringLayout,
  sequence: number,
  { count, elements }: SplitLocals,
  { kept, index, piece }: Readonly<Record<"kept" | "index" | "piece", number>>,
): NeutralInstr[] {
  const flat = strings.nativeStrTypeIdx;
  const pieceField = (field: number): NeutralInstr[] => flatStringField(piece, flat, field);
  return [
    get(count),
    { op: "sequence.new_default", type: sequence },
    set(kept),
    i32Const(0),
    set(index),
    ...counterLoopInstrs<NeutralInstr>({
      i: index,
      bound: [get(count)],
      body: [
        get(elements),
        get(index),
        { op: "sequence.get", type: sequence },
        { op: "value.to_object" },
        objectAs(flat),
        set(piece),
        get(kept),
        get(index),
        ...[NATIVE_STR_FIELD_LEN, NATIVE_STR_FIELD_OFF, NATIVE_STR_FIELD_DATA].flatMap(pieceField),
        ...wrapNativeWtf16String(strings, 0),
        { op: "value.from_object" },
        { op: "sequence.set", type: sequence },
      ],
    }),
  ];
}
