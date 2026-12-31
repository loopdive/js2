// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { FuncHandle, LocalDef, TypeHandle, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { wrapNativeWtf16String } from "./string-literal-bodies.js";
import {
  i32Const as i32,
  i32Local,
  ifEmpty,
  localGet as get,
  localSet as set,
  objectAs,
  objectIs,
  recordGet,
  recordSet,
} from "./emit-idioms.js";
import {
  CONS_STR_FIELD_LEFT,
  CONS_STR_FIELD_RIGHT,
  NATIVE_STR_FIELD_DATA,
  NATIVE_STR_FIELD_LEN,
  TAIL_STRING_USED_FIELD,
} from "./string-layouts.js";
import { copyFlat, flatOr, type FlatCopyLocals } from "./string-unit-copy.js";

/** Already resolved index spaces, not resource-admission authority. */
export interface StringConcatLayout {
  readonly strTypeIdx: TypeHandle;
  readonly strDataTypeIdx: TypeHandle;
  readonly anyStrTypeIdx: TypeHandle;
  readonly consStrTypeIdx: TypeHandle;
  /** (#9153) A short result of two parts keeps its hash, so a property found by it hashes it once; -1 where none does. */
  readonly hashedStrTypeIdx: TypeHandle;
  /** The types of texts that take a piece without a copy, where the backend has them. */
  readonly growing?: GrowingStrings;
}

export interface GrowingStrings {
  /** The right part of a rope (`createTailStringShape`). */
  readonly tail: TypeHandle;
  /** A short text (`createRoomyStringShape`). */
  readonly roomy: TypeHandle;
}

export interface StringConcatResources {
  readonly linear?: boolean;
  readonly flattenIdx: FuncHandle;
  readonly emptyIdentity: boolean;
}

export interface StringBatchedConcatResources {
  readonly linear?: boolean;
  readonly flattenIdx: FuncHandle;
  readonly concatIdx: FuncHandle;
  /** One independently produced literal sequence per original null guard. */
  readonly undefinedLiterals: readonly (readonly NeutralInstr[])[];
}

const FLAT_CONCAT_LIMIT = 64;
/** A tail takes pieces up to this length: a longer one is cheaper to share than to copy. */
const TAIL_PIECE = 64;
/** A tail starts with room for one such piece and doubles up to the most, so a text of n units has log n tails. */
const [FIRST_TAIL, LAST_TAIL] = [TAIL_PIECE, 1 << 15];
/** The used length of a full tail that another one has taken over from: no text ends there. */
const PASSED_ON = -1;
/** A short text gets room when a piece of less than a quarter of its length comes: most others end there. */
const PIECES_PER_TEXT = 4;
/** The room behind a short text. It is small, since the piece that brings it may be the last. */
const SHORT_ROOM = 8;

const [A, B] = [0, 1];
// The locals of the binary concat, in the order of its definition.
const [LEN_A, LEN_B, NEW_LEN, FLAT_A, FLAT_B] = [2, 3, 4, 5, 6];
const [DATA, AT, SOURCE, FROM, CURSOR] = [7, 8, 9, 10, 11];
const [ROPE, TAIL, ROOM, RIGHT, ROOMY] = [12, 13, 14, 15, 16];

const LINEAR_COPY: FlatCopyLocals = { data: DATA, at: AT, source: SOURCE, from: FROM };
const COPY: FlatCopyLocals = { ...LINEAR_COPY, cursor: CURSOR };

/** Each cast stands in the arm of its own test, where an engine need not check again. */
const whenIs = (operand: number, type: TypeHandle, cast: number, then: NeutralInstr[]): NeutralInstr[] => [
  get(operand),
  objectIs(type),
  ifEmpty<NeutralInstr>([get(operand), objectAs(type), set(cast), ...then]),
];

/** Both operands copied into one new sequence, with `room` more code units behind them. */
function copyBoth(layout: StringConcatLayout, flattenIdx: FuncHandle, room: number, copy = COPY): NeutralInstr[] {
  const flatten = (operand: number, flat: number): NeutralInstr[] => [
    get(operand),
    { op: "call", funcIdx: flattenIdx },
    set(flat),
  ];
  return [
    ...flatten(A, FLAT_A),
    ...flatten(B, FLAT_B),
    get(NEW_LEN),
    ...(room > 0 ? [i32(room), { op: "i32.add" as const }] : []),
    { op: "sequence.new_default", type: layout.strDataTypeIdx },
    set(DATA),
    i32(0),
    set(AT),
    ...copyFlat(layout, FLAT_A, LEN_A, copy),
    get(LEN_A),
    set(AT),
    ...copyFlat(layout, FLAT_B, LEN_B, copy),
  ];
}

/** The first `NEW_LEN` code units of `DATA` as the answer, a string of `type` with a place for its hash. */
const answerText = (layout: StringConcatLayout, type: TypeHandle): NeutralInstr[] => [
  get(NEW_LEN),
  i32(0),
  get(DATA),
  ...wrapNativeWtf16String({ nativeStrTypeIdx: layout.strTypeIdx, hashedStrTypeIdx: type }, 0),
  { op: "return" },
];

/**
 * (#9392) A short text that is built from small pieces has room behind it, and a piece goes there. The texts on the
 * way share the data until it is full. Each knows its own length, so none sees what comes behind it, and only the longest may write:
 * the last code unit of the data holds its length.
 */
function growShortText(layout: StringConcatLayout, flattenIdx: FuncHandle, roomy: TypeHandle): NeutralInstr[] {
  const data = layout.strDataTypeIdx;
  const usedAt: NeutralInstr[] = [get(DATA), get(DATA), { op: "sequence.length" }, i32(1), { op: "i32.sub" }];
  const answer: NeutralInstr[] = [
    ...usedAt,
    get(NEW_LEN),
    { op: "sequence.set", type: data },
    ...answerText(layout, roomy),
  ];
  return [
    ...whenIs(A, roomy, ROOMY, [
      get(ROOMY),
      recordGet(roomy, NATIVE_STR_FIELD_DATA),
      set(DATA),
      ...usedAt,
      { op: "sequence.get_unsigned", type: data },
      get(LEN_A),
      { op: "i32.eq" },
      get(NEW_LEN),
      get(DATA),
      { op: "sequence.length" },
      { op: "i32.lt_u" },
      { op: "i32.and" },
      ifEmpty<NeutralInstr>([
        get(B),
        { op: "call", funcIdx: flattenIdx },
        set(FLAT_B),
        get(LEN_A),
        set(AT),
        ...copyFlat(layout, FLAT_B, LEN_B, COPY),
        ...answer,
      ]),
    ]),
    get(LEN_B),
    i32(PIECES_PER_TEXT),
    { op: "i32.mul" },
    get(LEN_A),
    { op: "i32.lt_u" },
    ifEmpty<NeutralInstr>([...copyBoth(layout, flattenIdx, SHORT_ROOM), ...answer]),
  ];
}

/**
 * Appending to a rope writes the text into the rope's tail: a flat string with room behind its text, which the ropes
 * of all earlier prefixes share. Each of them takes only as many code units of it as its own length leaves after its
 * left part (`buildStringCopyTreeDefinition`). So a text built piece by piece is a few large parts, not one per piece.
 * Only the longest of the ropes may write: the tail's `used` tells. A first append to a flat string makes a plain
 * rope, since most texts end there.
 */
function appendToTail(layout: StringConcatLayout, tailType: TypeHandle): NeutralInstr[] {
  const { strTypeIdx, anyStrTypeIdx, consStrTypeIdx } = layout;
  const left: NeutralInstr[] = [get(ROPE), recordGet(consStrTypeIdx, CONS_STR_FIELD_LEFT)];
  const answer = (leftPart: NeutralInstr[]): NeutralInstr[] => [
    get(NEW_LEN),
    ...leftPart,
    get(TAIL),
    { op: "record.new", type: consStrTypeIdx },
    { op: "return" },
  ];
  const intoRoom: NeutralInstr[] = [
    get(TAIL),
    recordGet(tailType, NATIVE_STR_FIELD_DATA),
    set(DATA),
    ...copyFlat(layout, FLAT_B, LEN_B, COPY),
    get(TAIL),
    get(AT),
    get(LEN_B),
    { op: "i32.add" },
    recordSet(tailType, TAIL_STRING_USED_FIELD),
    ...answer(left),
  ];
  const newTail: NeutralInstr[] = [
    get(ROOM),
    { op: "sequence.new_default", type: layout.strDataTypeIdx },
    set(DATA),
    i32(0),
    set(AT),
    ...copyFlat(layout, FLAT_B, LEN_B, COPY),
    get(ROOM),
    i32(0),
    get(DATA),
    get(LEN_B),
    { op: "record.new", type: tailType },
    set(TAIL),
    ...answer([get(A)]),
  ];
  const intoOwnTail: NeutralInstr[] = [
    get(LEN_A),
    ...left,
    recordGet(anyStrTypeIdx, NATIVE_STR_FIELD_LEN),
    { op: "i32.sub" },
    set(AT),
    get(TAIL),
    recordGet(tailType, TAIL_STRING_USED_FIELD),
    get(AT),
    { op: "i32.eq" },
    ifEmpty<NeutralInstr>([
      get(TAIL),
      recordGet(tailType, NATIVE_STR_FIELD_LEN),
      set(ROOM),
      get(ROOM),
      get(AT),
      { op: "i32.sub" },
      get(LEN_B),
      { op: "i32.ge_u" },
      ifEmpty<NeutralInstr>(intoRoom),
      get(ROOM),
      i32(LAST_TAIL),
      { op: "i32.lt_u" },
      ifEmpty<NeutralInstr>([get(ROOM), i32(1), { op: "i32.shl" }, set(ROOM)]),
      // Full: the next tail takes over, once. Another text that goes on from here starts a small one.
      get(TAIL),
      i32(PASSED_ON),
      recordSet(tailType, TAIL_STRING_USED_FIELD),
    ]),
  ];
  return whenIs(A, consStrTypeIdx, ROPE, [
    ...whenIs(B, strTypeIdx, FLAT_B, [
      get(LEN_B),
      i32(TAIL_PIECE),
      { op: "i32.le_u" },
      ifEmpty<NeutralInstr>([
        i32(FIRST_TAIL),
        set(ROOM),
        get(ROPE),
        recordGet(consStrTypeIdx, CONS_STR_FIELD_RIGHT),
        set(RIGHT),
        ...whenIs(RIGHT, tailType, TAIL, intoOwnTail),
        ...newTail,
      ]),
    ]),
  ]);
}

/** Complete binary concat body; registration and the environment switch stay with the caller. */
export function buildStringConcatDefinition(
  layout: StringConcatLayout,
  resources: StringConcatResources,
): { locals: LocalDef[]; body: NeutralInstr[] } {
  const { strTypeIdx, strDataTypeIdx, anyStrTypeIdx, consStrTypeIdx, hashedStrTypeIdx, growing } = layout;
  const { flattenIdx, emptyIdentity } = resources;
  const copy = resources.linear && !growing ? LINEAR_COPY : COPY;
  const data = { kind: "ref" as const, typeIdx: strDataTypeIdx };
  // Returning the other immutable string avoids a copy for `let out = ""; out += value`.
  const unlessEmpty = (length: number, other: number): NeutralInstr[] => [
    get(length),
    { op: "i32.eqz" },
    ifEmpty<NeutralInstr>([get(other), { op: "return" }]),
  ];
  const length = (operand: number, local: number): NeutralInstr[] => [
    get(operand),
    recordGet(anyStrTypeIdx, NATIVE_STR_FIELD_LEN),
    set(local),
  ];
  return {
    locals: [
      ...["lenA", "lenB", "newLen"].map(i32Local),
      ...["flatA", "flatB"].map((name) => ({ name, type: { kind: "ref" as const, typeIdx: strTypeIdx } })),
      { name: "data", type: data },
      i32Local("at"),
      { name: "source", type: data },
      i32Local("from"),
      ...(copy.cursor === undefined ? [] : [i32Local("cursor")]),
      ...(growing === undefined
        ? []
        : [
            { name: "rope", type: { kind: "ref" as const, typeIdx: consStrTypeIdx } },
            { name: "tail", type: { kind: "ref" as const, typeIdx: growing.tail } },
            i32Local("room"),
            { name: "right", type: { kind: "ref" as const, typeIdx: anyStrTypeIdx } },
            { name: "roomy", type: { kind: "ref" as const, typeIdx: growing.roomy } },
          ]),
    ],
    body: [
      ...length(A, LEN_A),
      ...length(B, LEN_B),
      ...(emptyIdentity ? [...unlessEmpty(LEN_A, B), ...unlessEmpty(LEN_B, A)] : []),
      get(LEN_A),
      get(LEN_B),
      { op: "i32.add" },
      set(NEW_LEN),
      get(NEW_LEN),
      i32(FLAT_CONCAT_LIMIT),
      { op: "i32.lt_u" },
      ifEmpty<NeutralInstr>([
        ...(growing === undefined ? [] : growShortText(layout, flattenIdx, growing.roomy)),
        ...copyBoth(layout, flattenIdx, 0, copy),
        ...answerText(layout, hashedStrTypeIdx),
      ]),
      ...(growing === undefined ? [] : appendToTail(layout, growing.tail)),
      get(NEW_LEN),
      get(A),
      get(B),
      { op: "record.new", type: consStrTypeIdx },
    ],
  };
}

/** Complete fixed-arity concat body with detached literal dependencies. */
export function buildStringBatchedConcatDefinition(
  layout: Pick<StringConcatLayout, "strTypeIdx" | "strDataTypeIdx" | "anyStrTypeIdx">,
  arity: number,
  resources: StringBatchedConcatResources,
): { locals: LocalDef[]; body: NeutralInstr[] } {
  if (!Number.isInteger(arity) || arity < 2 || resources.undefinedLiterals.length !== arity)
    throw new Error("native batched concat: literal population must match arity");
  for (let index = 0; index < arity; index++)
    if (!Array.isArray(resources.undefinedLiterals[index]))
      throw new Error("native batched concat: missing literal sequence");
  const { strTypeIdx, strDataTypeIdx, anyStrTypeIdx } = layout;
  const { flattenIdx, concatIdx } = resources;
  // Params: operand0..operandN-1; then the locals, in the order of the definition.
  const [total, flat, count] = [arity, arity + 1, arity + 2];
  const copy: FlatCopyLocals = {
    data: arity + 3,
    at: arity + 4,
    source: arity + 5,
    from: arity + 6,
    ...(resources.linear ? {} : { cursor: arity + 7 }),
  };
  const length = (operand: number): NeutralInstr[] => [get(operand), recordGet(anyStrTypeIdx, NATIVE_STR_FIELD_LEN)];
  const body: NeutralInstr[] = [];
  // (#4394) Null-carrier ToString guard. A statically-string-typed operand can
  // carry the null $AnyString sentinel at runtime — the JS `undefined` of a
  // missing property/param that flowed through a string-typed slot (the #3548
  // carrier convention; e.g. `expectedErrorConstructor.name` in the test262
  // asyncHelpers, JSDoc-typed `string`). The length sum below would trap on it
  // ("dereferencing a null pointer in __str_concat_N"). §7.1.17 ToString of
  // that carrier is "undefined", so substitute exactly that — never the empty
  // string, which would silently corrupt the concatenation.
  const readPart = (operand: number): NeutralInstr[] => {
    const read: NeutralInstr[] = [get(operand), { op: "call", funcIdx: flattenIdx }];
    return resources.linear ? flatOr(operand, strTypeIdx, [...read, { op: "object.non_null" }]) : read;
  };
  const operands = Array.from({ length: arity }, (_, index) => index);
  for (const index of operands) {
    body.push(
      { op: "local.get", index },
      { op: "object.is_null" },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [...structuredClone(resources.undefinedLiterals[index]!), { op: "local.set", index }],
      },
    );
  }
  body.push(
    i32(0),
    ...operands.flatMap((operand) => [...length(operand), { op: "i32.add" as const }]),
    set(total),
    get(total),
    i32(FLAT_CONCAT_LIMIT),
    { op: "i32.lt_u" },
    ifEmpty<NeutralInstr>([
      get(total),
      { op: "sequence.new_default", type: strDataTypeIdx },
      set(copy.data),
      i32(0),
      set(copy.at),
      ...operands.flatMap((operand) => [
        ...readPart(operand),
        set(flat),
        ...length(operand),
        set(count),
        ...copyFlat(layout, flat, count, copy),
        get(copy.at),
        get(count),
        { op: "i32.add" as const },
        set(copy.at),
      ]),
      get(total),
      i32(0),
      get(copy.data),
      { op: "record.new", type: strTypeIdx },
      { op: "return" },
    ]),
    // A longer result is joined from the left, as the operators would.
    get(0),
    ...operands.slice(1).flatMap((operand) => [get(operand), { op: "call" as const, funcIdx: concatIdx }]),
  );
  const data = { kind: "ref" as const, typeIdx: strDataTypeIdx };
  return {
    locals: [
      i32Local("total"),
      { name: "flat", type: { kind: "ref", typeIdx: strTypeIdx } },
      i32Local("count"),
      { name: "data", type: data },
      i32Local("at"),
      { name: "source", type: data },
      i32Local("from"),
      ...(resources.linear ? [] : [i32Local("cursor")]),
    ],
    body,
  };
}
