// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  ASCII_TOKEN_REGION_BITMAP,
  ASCII_TOKEN_REGION_CONSUME,
  ASCII_TOKEN_REGION_EXIT,
  ASCII_TOKEN_REGION_SKIP,
  ASCII_TOKEN_REGION_PARAMETERS,
  ASCII_TOKEN_REGION_PUNCTUATION,
  ASCII_TOKEN_REGION_PUNCTUATION_BITMAP,
  ASCII_TOKEN_REGION_WORD,
  ASCII_TOKEN_REGION_WORD_SHIFT,
  type AsciiTokenRegionField,
  asciiTokenRegionOperand,
} from "../../../shared/contracts/ascii-token-region.js";
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import { type NeutralInstr, type PlainInstr, SMALL_INTEGER } from "../../../wasm/model/neutral-instructions.js";
import { type BuiltinFunctionDefinition } from "./builtin-function-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { CLOSURE_BAG_FIELD_IDX } from "./closure-layouts.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import {
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
} from "./ordinary-object-descriptor-common.js";
import { ASCII_METHOD_IDENTITY_FIELD } from "./source-function-object-bodies.js";
import type { NativeStringLayout } from "./string-layouts.js";
import { localGet } from "./emit-idioms.js";
import { buildFlatStringView } from "./string-substring-body.js";

import { buildTriviaOptionGuards, buildTriviaStep } from "./scan-proven-trivia.js";

interface CursorOperands {
  readonly kernel: BuiltinFunctionPrototypeOperands;
  readonly strings: NativeStringLayout;
  readonly stringPrototype: number;
  readonly charCodeAt: FuncHandle;
  readonly charCodeAtKey: readonly NeutralInstr[];
  readonly flatten: FuncHandle;
}
const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const tee = (index: number): PlainInstr => ({ op: "local.tee", index });
const n = (value: number): PlainInstr => ({ op: "i32.const", value });
const call = (funcIdx: FuncHandle): PlainInstr => ({ op: "call", funcIdx });
const test = (typeIdx: number): NeutralInstr => ({ op: "object.is", type: typeIdx });
const cast = (typeIdx: number): NeutralInstr => ({ op: "object.as", type: typeIdx });
const field = (typeIdx: number, fieldIdx: number): NeutralInstr => ({
  op: "record.get",
  type: typeIdx,
  field: fieldIdx,
});
const miss = (depth = 0): PlainInstr => ({ op: "br_if", depth });
const empty = { kind: "empty" } as const;
const i32 = { kind: "i32" } as const;
type CursorMode =
  | { kind: "methods"; methodBag: number }
  | { kind: "word"; methodBag: number; slice: FuncHandle; sliceKey: readonly NeutralInstr[] }
  | { kind: "dispatch"; methodBag: number; toBoolean: FuncHandle }
  | { kind: "switch" }
  | { kind: "terminator" }
  | {
      kind: "trivia";
      methodBag: number;
      boxedBoolean: number;
      indexOf: FuncHandle;
      indexOfKey: readonly NeutralInstr[];
    };

function verifyStringMethod(
  d: CursorOperands,
  property: number,
  checkDescriptor: (local: number) => NeutralInstr[],
  key: readonly NeutralInstr[],
  getter: FuncHandle,
): NeutralInstr[] {
  const { objectTypeIdx: obj, entryTypeIdx: entry } = d.kernel;
  return [
    { op: "global.get", index: d.stringPrototype },
    { op: "value.to_object" },
    cast(obj),
    ...structuredClone(key),
    call(d.kernel.findOrdinary),
    set(property),
    ...checkDescriptor(property),
    get(property),
    field(entry, PROP_ENTRY_FIELD.value),
    { op: "value.from_object" },
    call(getter),
    call(d.kernel.sameValue),
    { op: "i32.eqz" },
    miss(),
  ];
}

function matchBitmap(character: number, first: number): NeutralInstr[] {
  const bitmapPair = (lower: number, upper: number): NeutralInstr[] => [
    get(character),
    n(32),
    { op: "i32.and" },
    {
      op: "if",
      blockType: { kind: "val", type: i32 },
      then: [get(upper)],
      else: [get(lower)],
    },
  ];
  return [
    get(character),
    n(64),
    { op: "i32.and" },
    {
      op: "if",
      blockType: { kind: "val", type: i32 },
      then: bitmapPair(first + 2, first + 3),
      else: bitmapPair(first, first + 1),
    },
    get(character),
    { op: "i32.shr_u" },
    n(1),
    { op: "i32.and" },
  ];
}

/** The source already evaluated both locals. Match their current values without coercion. */
function checkWordInputs(stringType: number, raw: number, start: number): NeutralInstr[] {
  return [
    get(7),
    { op: "value.to_object" },
    tee(raw),
    test(stringType),
    { op: "i32.eqz" },
    miss(),
    get(raw),
    cast(stringType),
    field(stringType, 0),
    miss(),
    get(8),
    { op: "value.to_object" },
    tee(raw),
    test(SMALL_INTEGER),
    { op: "i32.eqz" },
    miss(),
    get(raw),
    cast(SMALL_INTEGER),
    { op: "integer.unbox" },
    get(start),
    { op: "i32.ne" },
    miss(),
  ];
}

/**
 * Operands: the receiver and its keys (the word and token-region scans also take their source values), then the
 * accepted ASCII bitmap and, except for a terminator scan, the exiting one, four i32 words each. Locals follow.
 */
const ACCEPTED_BITMAP = { switch: 3, terminator: 4, methods: 7, word: 9, trivia: 10 } as const;
type ScanKind = keyof typeof ACCEPTED_BITMAP;

const exitBitmap = (kind: ScanKind): number => ACCEPTED_BITMAP[kind] + 4;

function cursorOperands(kind: CursorMode["kind"]) {
  if (kind === "dispatch") return { accepted: ASCII_TOKEN_REGION_BITMAP, firstLocal: ASCII_TOKEN_REGION_PARAMETERS };
  const exits = exitBitmap(kind);
  return { accepted: ACCEPTED_BITMAP[kind], firstLocal: kind === "terminator" ? exits : exits + 4 };
}

interface CursorFinish {
  readonly start: number;
  readonly cursor: number;
  readonly character: number;
  readonly length: number;
  readonly consumed: number;
  readonly terminator: number;
  readonly publish: readonly NeutralInstr[];
}

function finishCursor(
  kind: Exclude<CursorMode["kind"], "dispatch">,
  { start, cursor, character, length, consumed, terminator, publish }: CursorFinish,
  wordResult: readonly NeutralInstr[],
): NeutralInstr[] {
  if (kind === "terminator")
    return [
      get(cursor),
      get(length),
      { op: "i32.ge_u" },
      miss(),
      get(character),
      get(terminator),
      { op: "i32.ne" },
      miss(),
      ...publish,
      n(1),
    ];
  const exits = exitBitmap(kind);
  const count: NeutralInstr[] = [get(cursor), get(start), { op: "i32.sub" }];
  if (kind === "word")
    return [
      ...count,
      { op: "i32.eqz" },
      miss(),
      get(cursor),
      get(length),
      { op: "i32.lt_u" },
      {
        op: "if",
        blockType: empty,
        then: [
          get(character),
          n(128),
          { op: "i32.ge_u" },
          miss(1),
          ...matchBitmap(character, exits),
          { op: "i32.eqz" },
          miss(1),
        ],
      },
      ...wordResult,
    ];
  return [
    ...count,
    tee(consumed),
    { op: "if", blockType: empty, then: [...publish] },
    get(cursor),
    get(length),
    { op: "i32.ge_u" },
    {
      op: "if",
      blockType: { kind: "val", type: i32 },
      then: [n(1)],
      else: [get(character), n(128), { op: "i32.lt_u" }, ...matchBitmap(character, exits), { op: "i32.and" }],
    },
    // The low bit marks completion: EOF or a proven exit. Methods also report the consumed count above it.
    ...(kind === "methods"
      ? ([get(consumed), n(1), { op: "i32.shl" }, { op: "i32.or" }] satisfies NeutralInstr[])
      : []),
  ];
}

/** Allocate the shared cursor frame and the additional locals for its selected operation. */
function cursorLocals(mode: CursorMode, strings: NativeStringLayout, obj: number, entry: number) {
  const { anyStrTypeIdx, nativeStrTypeIdx, nativeStrDataTypeIdx } = strings;
  const first = cursorOperands(mode.kind).firstLocal;
  const [
    raw,
    receiver,
    parent,
    property,
    position,
    flat,
    data,
    start,
    cursor,
    length,
    offset,
    character,
    consumed,
    input,
  ] = [
    first,
    first + 1,
    first + 2,
    first + 3,
    first + 4,
    first + 5,
    first + 6,
    first + 7,
    first + 8,
    first + 9,
    first + 10,
    first + 11,
    first + 12,
    first + 13,
  ];
  const terminator = input + 1;
  const context = input + 1;
  const dispatchOptions = input + 2;
  const destination = input + 3;
  const ref = (typeIdx: number) => ({ kind: "ref_null" as const, typeIdx });
  const locals: LocalDef[] = [
    { name: "value", type: { kind: "anyref" } },
    { name: "ordinaryReceiver", type: ref(obj) },
    { name: "immediatePrototype", type: ref(obj) },
    { name: "descriptor", type: ref(entry) },
    { name: "positionDescriptor", type: ref(entry) },
    { name: "flatString", type: ref(nativeStrTypeIdx) },
    { name: "codeUnits", type: { kind: "ref", typeIdx: nativeStrDataTypeIdx } },
    ...["start", "cursor", "length", "offset", "character", "consumed"].map((name) => ({ name, type: i32 })),
    { name: "inputString", type: ref(anyStrTypeIdx) },
    ...(mode.kind === "trivia"
      ? [
          { name: "triviaOptions", type: ref(obj) },
          ...["locationsChecked", "callbackChecked", "lineChecked", "blockChecked", "lookahead", "commentEnd"].map(
            (name) => ({ name, type: i32 }),
          ),
        ]
      : []),
    ...(mode.kind === "terminator" ? [{ name: "terminator", type: i32 }] : []),
    ...(mode.kind === "dispatch"
      ? [
          { name: "context", type: ref(obj) },
          { name: "options", type: ref(obj) },
          { name: "destination", type: ref(entry) },
        ]
      : []),
  ];
  return {
    raw,
    receiver,
    parent,
    property,
    position,
    flat,
    data,
    start,
    cursor,
    length,
    offset,
    character,
    consumed,
    input,
    context,
    dispatchOptions,
    destination,
    terminator,
    locals,
  };
}

function readCodeUnit(data: number, offset: number, cursor: number, nativeStrDataTypeIdx: number): NeutralInstr[] {
  return [
    get(data),
    get(offset),
    get(cursor),
    { op: "i32.add" },
    { op: "sequence.get_unsigned", type: nativeStrDataTypeIdx },
  ];
}

function readTerminator(raw: number, terminator: number): NeutralInstr[] {
  return [
    get(3),
    { op: "value.to_object" },
    tee(raw),
    test(SMALL_INTEGER),
    { op: "i32.eqz" },
    miss(),
    get(raw),
    cast(SMALL_INTEGER),
    { op: "integer.unbox" },
    tee(terminator),
    n(128),
    { op: "i32.ge_u" },
    miss(),
  ];
}

function writePosition(
  entry: number,
  position: number,
  cursor: number,
  update: readonly NeutralInstr[] = [],
): NeutralInstr[] {
  return [
    get(position),
    get(cursor),
    ...update,
    { op: "integer.box" },
    { op: "record.set", type: entry, field: PROP_ENTRY_FIELD.value },
  ];
}

function punctuationDispatch(
  character: number,
  authenticate: readonly NeutralInstr[],
  advance: readonly NeutralInstr[],
): NeutralInstr {
  return {
    op: "block",
    blockType: empty,
    body: [
      ...matchBitmap(character, ASCII_TOKEN_REGION_PUNCTUATION_BITMAP),
      { op: "i32.eqz" },
      miss(),
      ...authenticate,
      ...advance,
      get(character),
      n(ASCII_TOKEN_REGION_PUNCTUATION),
      { op: "i32.or" },
      { op: "return" },
    ],
  };
}

/** Probe the branch before its first observable read. The inner block
 * catches every guard miss. Its success edge leaves the if with a checked
 * ASCII code unit and a native cursor. A displaced key, non-data property,
 * replaced method or unproved loop step resumes at the source condition.
 * Nothing writes the user-visible cursor until the exit is certain. */
function dispatchCursor(
  frame: ReturnType<typeof cursorLocals>,
  entry: number,
  read: readonly NeutralInstr[],
  proof: readonly NeutralInstr[],
  punctuation: NeutralInstr,
): NeutralInstr[] {
  const { position, cursor, start, length, character, destination } = frame;
  const scan: NeutralInstr = {
    op: "loop",
    blockType: empty,
    body: [
      get(cursor),
      get(length),
      { op: "i32.ge_u" },
      miss(2),
      ...read,
      tee(character),
      n(ASCII_TOKEN_REGION_WORD),
      { op: "i32.ge_u" },
      miss(2),
      ...matchBitmap(character, ASCII_TOKEN_REGION_EXIT),
      { op: "br_if", depth: 1 },
      ...matchBitmap(character, ASCII_TOKEN_REGION_CONSUME),
      { op: "i32.eqz" },
      miss(2),
      get(cursor),
      n(1),
      { op: "i32.add" },
      set(cursor),
      { op: "br", depth: 0 },
    ],
  };
  return [
    get(ASCII_TOKEN_REGION_SKIP),
    {
      op: "if",
      blockType: empty,
      then: [
        {
          op: "block",
          blockType: empty,
          body: [
            ...proof,
            { op: "block", blockType: empty, body: [scan] },
            get(cursor),
            get(start),
            { op: "i32.ne" },
            { op: "if", blockType: empty, then: writePosition(entry, position, cursor) },
            { op: "br", depth: 1 },
          ],
        },
        { op: "br", depth: 1 },
      ],
      else: [...read, tee(character), n(ASCII_TOKEN_REGION_WORD), { op: "i32.ge_u" }, miss(1)],
    },
    // The punctuation arm may still select the ordinary dispatch for the same character.
    get(destination),
    get(position),
    field(entry, PROP_ENTRY_FIELD.value),
    { op: "record.set", type: entry, field: PROP_ENTRY_FIELD.value },
    punctuation,
    get(character),
    ...matchBitmap(character, ASCII_TOKEN_REGION_BITMAP),
    n(ASCII_TOKEN_REGION_WORD_SHIFT),
    { op: "i32.shl" },
    { op: "i32.or" },
  ];
}

function triviaAtCursor(
  d: CursorOperands,
  mode: Extract<CursorMode, { kind: "trivia" }>,
  frame: ReturnType<typeof cursorLocals>,
  find: (base: number, key: number) => NeutralInstr[],
  checkDescriptor: (local: number) => NeutralInstr[],
  verifySourceMethod: (methodBag: number, key: number, source: number) => NeutralInstr[],
): NeutralInstr[] {
  const { input, cursor, length, data, offset, character, receiver, property, raw } = frame;
  return buildTriviaStep(
    {
      cursor,
      length,
      input: data,
      dataType: d.strings.nativeStrDataTypeIdx,
      offset,
      character,
      lookahead: input + 6,
      commentEnd: input + 7,
    },
    {
      locationsChecked: input + 2,
      callbackChecked: input + 3,
      lineChecked: input + 4,
      blockChecked: input + 5,
      ...buildTriviaOptionGuards({
        receiver,
        options: input + 1,
        property,
        raw,
        objectType: d.kernel.objectTypeIdx,
        entryType: d.kernel.entryTypeIdx,
        boxedBoolean: mode.boxedBoolean,
        find,
        checkDescriptor,
      }),
      line: verifySourceMethod(mode.methodBag, 6, 7),
      block: [
        ...verifySourceMethod(mode.methodBag, 8, 9),
        ...verifyStringMethod(d, property, checkDescriptor, mode.indexOfKey, mode.indexOf),
      ],
    },
  );
}

/** A checked String/data prefix. The source planner supplies closed method bodies and a pure ASCII predicate. */
export function buildAdvanceAsciiPrefixDefinition(d: CursorOperands, mode: CursorMode): BuiltinFunctionDefinition {
  const k = d.kernel;
  const { anyStrTypeIdx, nativeStrTypeIdx, nativeStrDataTypeIdx } = d.strings;
  const { objectTypeIdx: obj, entryTypeIdx: entry } = k;
  const frame = cursorLocals(mode, d.strings, obj, entry);
  const {
    raw,
    receiver,
    parent,
    property,
    position,
    flat,
    data,
    start,
    cursor,
    length,
    offset,
    character,
    consumed,
    input,
    context,
    dispatchOptions,
    destination,
    terminator,
    locals,
  } = frame;
  const find = (base: number, key: number): NeutralInstr[] => [
    get(base),
    { op: "object.non_null" },
    get(key),
    call(k.findOrdinary),
  ];
  const cursorArgument = (field: AsciiTokenRegionField, existingIndex: number) =>
    mode.kind === "dispatch" ? asciiTokenRegionOperand(field) : existingIndex;
  const checkDescriptor = (local: number, writable = false): NeutralInstr[] => [
    get(local),
    { op: "object.is_null" },
    miss(),
    ...maskOwnDataEntryFlags(entry, local, writable),
    n(writable ? flags.writable : 0),
    { op: "i32.ne" },
    miss(),
  ];
  const verifySourceMethod = (methodBag: number, key: number, source: number): NeutralInstr[] => [
    ...find(receiver, key),
    tee(property),
    { op: "object.is_null" },
    {
      op: "if",
      blockType: empty,
      then: [
        get(parent),
        { op: "object.is_null" },
        miss(1),
        get(parent),
        field(obj, OBJECT_FIELD.flags),
        miss(1),
        ...find(parent, key),
        set(property),
      ],
    },
    ...checkDescriptor(property),
    get(property),
    field(entry, PROP_ENTRY_FIELD.value),
    tee(raw),
    test(k.rootTypeIdx),
    { op: "i32.eqz" },
    miss(),
    get(raw),
    cast(k.rootTypeIdx),
    field(k.rootTypeIdx, CLOSURE_BAG_FIELD_IDX),
    { op: "value.to_object" },
    tee(raw),
    test(methodBag),
    { op: "i32.eqz" },
    miss(),
    get(raw),
    cast(methodBag),
    field(methodBag, ASCII_METHOD_IDENTITY_FIELD),
    get(source),
    call(k.sameValue),
    { op: "i32.eqz" },
    miss(),
  ];
  const triviaStep =
    mode.kind === "trivia" ? triviaAtCursor(d, mode, frame, find, checkDescriptor, verifySourceMethod) : [];
  const { accepted } = cursorOperands(mode.kind);
  const terminatorTest: NeutralInstr[] =
    mode.kind === "terminator" ? [get(character), get(terminator), { op: "i32.eq" }, miss(1)] : [];
  const charAtCursor = readCodeUnit(data, offset, cursor, nativeStrDataTypeIdx);
  const scan: NeutralInstr[] = [
    get(cursor),
    get(length),
    { op: "i32.ge_u" },
    miss(1),
    ...charAtCursor,
    tee(character),
    ...triviaStep,
    n(128),
    { op: "i32.ge_u" },
    miss(1),
    ...terminatorTest,
    ...matchBitmap(character, accepted),
    { op: "i32.eqz" },
    miss(1),
    get(cursor),
    n(1),
    { op: "i32.add" },
    set(cursor),
    { op: "br", depth: 0 },
  ];
  const publish = writePosition(entry, position, cursor);
  const ordinaryOperand = (local: number): NeutralInstr[] => [
    tee(raw),
    test(obj),
    { op: "i32.eqz" },
    miss(),
    get(raw),
    cast(obj),
    tee(local),
    field(obj, OBJECT_FIELD.flags),
    miss(),
  ];
  const checkedEntry = (base: number, key: number, to: number, writable = false): NeutralInstr[] => [
    ...find(base, key),
    set(to),
    ...checkDescriptor(to, writable),
  ];
  const readData = (base: number, key: number): NeutralInstr[] => [
    ...checkedEntry(base, key, property),
    get(property),
    field(entry, PROP_ENTRY_FIELD.value),
  ];
  const falsy = (base: number, key: number, toBoolean: FuncHandle): NeutralInstr[] => [
    ...readData(base, key),
    { op: "value.from_object" },
    call(toBoolean),
    miss(),
  ];
  const dispatchGuards: NeutralInstr[] =
    mode.kind === "dispatch"
      ? [
          ...checkedEntry(receiver, asciiTokenRegionOperand("start"), destination, true),
          ...readData(receiver, asciiTokenRegionOperand("options")),
          ...ordinaryOperand(dispatchOptions),
          ...falsy(dispatchOptions, asciiTokenRegionOperand("locations"), mode.toBoolean),
          get(asciiTokenRegionOperand("context")),
          { op: "value.to_object" },
          ...ordinaryOperand(context),
          ...falsy(context, asciiTokenRegionOperand("override"), mode.toBoolean),
          ...readData(dispatchOptions, asciiTokenRegionOperand("version")),
          test(SMALL_INTEGER),
          { op: "i32.eqz" },
          miss(),
        ]
      : [];
  const answer: NeutralInstr[] =
    mode.kind === "dispatch"
      ? dispatchCursor(
          frame,
          entry,
          charAtCursor,
          [
            ...checkDescriptor(position, true),
            ...falsy(context, asciiTokenRegionOperand("preserve"), mode.toBoolean),
            ...verifySourceMethod(
              mode.methodBag,
              asciiTokenRegionOperand("skip"),
              asciiTokenRegionOperand("skipSource"),
            ),
          ],
          punctuationDispatch(
            character,
            [
              ...checkDescriptor(position, true),
              ...verifySourceMethod(
                mode.methodBag,
                asciiTokenRegionOperand("other"),
                asciiTokenRegionOperand("otherSource"),
              ),
            ],
            writePosition(entry, position, cursor, [n(1), { op: "i32.add" }]),
          ),
        )
      : [
          {
            op: "block",
            blockType: empty,
            body: [{ op: "loop", blockType: empty, body: scan }],
          },
          ...finishCursor(
            mode.kind,
            { start, cursor, character, length, consumed, terminator, publish },
            mode.kind === "word"
              ? [
                  ...verifyStringMethod(d, property, checkDescriptor, mode.sliceKey, mode.slice),
                  ...publish,
                  ...buildFlatStringView(nativeStrTypeIdx, start, cursor, offset, [localGet(data)]),
                  { op: "value.from_object" } as const,
                ]
              : [],
          ),
        ];
  return {
    locals,
    body: [
      {
        op: "block",
        blockType: empty,
        body: [
          { op: "global.get", index: k.state },
          n(2),
          { op: "i32.ne" },
          miss(),
          get(cursorArgument("receiver", 0)),
          { op: "value.to_object" },
          ...ordinaryOperand(receiver),
          get(receiver),
          field(obj, OBJECT_FIELD.proto),
          set(parent),
          ...checkedEntry(receiver, cursorArgument("position", 1), position, mode.kind !== "dispatch"),
          get(position),
          field(entry, PROP_ENTRY_FIELD.value),
          tee(raw),
          test(SMALL_INTEGER),
          { op: "i32.eqz" },
          miss(),
          get(raw),
          cast(SMALL_INTEGER),
          { op: "integer.unbox" },
          tee(start),
          tee(cursor),
          n(0),
          { op: "i32.lt_s" },
          miss(),
          ...readData(receiver, cursorArgument("input", 2)),
          tee(raw),
          test(anyStrTypeIdx),
          { op: "i32.eqz" },
          miss(),
          get(raw),
          cast(anyStrTypeIdx),
          tee(input),
          field(anyStrTypeIdx, 0),
          tee(length),
          n(0x3fffffff),
          { op: "i32.gt_u" },
          miss(),
          get(start),
          get(length),
          { op: "i32.ge_u" },
          miss(),
          ...(mode.kind === "terminator" ? readTerminator(raw, terminator) : []),
          ...(mode.kind === "word" ? checkWordInputs(anyStrTypeIdx, raw, start) : []),
          // Preserve the source's lookup protocol. Checking a live data descriptor never invokes an accessor.
          ...dispatchGuards,
          ...(mode.kind === "methods" || mode.kind === "word" || mode.kind === "dispatch"
            ? [
                ...verifySourceMethod(mode.methodBag, cursorArgument("forward", 3), cursorArgument("forwardSource", 4)),
                ...verifySourceMethod(mode.methodBag, cursorArgument("reader", 5), cursorArgument("readerSource", 6)),
              ]
            : []),
          ...(mode.kind === "dispatch"
            ? verifySourceMethod(
                mode.methodBag,
                asciiTokenRegionOperand("dispatch"),
                asciiTokenRegionOperand("dispatchSource"),
              )
            : []),
          ...verifyStringMethod(d, property, checkDescriptor, d.charCodeAtKey, d.charCodeAt),
          get(input),
          { op: "object.non_null" },
          call(d.flatten),
          set(flat),
          get(flat),
          field(nativeStrTypeIdx, 2),
          set(data),
          get(flat),
          field(nativeStrTypeIdx, 1),
          set(offset),
          ...answer,
          { op: "return" },
        ],
      },
      mode.kind === "word" ? { op: "value.null" } : n(mode.kind === "dispatch" ? -1 : 0),
    ],
  };
}
