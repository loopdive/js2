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
import {
  ASCII_WORD_ENTRY_BITMAP,
  ASCII_WORD_ENTRY_FLAG,
  ASCII_WORD_ENTRY_METHOD_PROOF,
  ASCII_WORD_ENTRY_OPTIONS,
  ASCII_WORD_ENTRY_OPTIONS_PROVED,
  ASCII_WORD_ENTRY_PARAMETERS,
  ASCII_WORD_ENTRY_VERSION,
} from "../../../shared/contracts/ascii-word-entry.js";
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import {
  COMPARABLE_OBJECT,
  SMALL_INTEGER,
  type NeutralInstr,
  type PlainInstr,
} from "../../../wasm/model/neutral-instructions.js";
import { BUILTIN_REALM_INITIALIZED, type BuiltinFunctionDefinition } from "./builtin-function-bodies.js";
import { BUILTIN_GUARDED_FLAG } from "./builtin-function-layouts.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { CLOSURE_BAG_FIELD_IDX } from "./closure-layouts.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import {
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
} from "./ordinary-object-descriptor-common.js";
import { ASCII_METHOD_IDENTITY_FIELD } from "./source-function-object-bodies.js";
import {
  NATIVE_STR_FIELD_DATA,
  NATIVE_STR_FIELD_LEN,
  NATIVE_STR_FIELD_OFF,
  type NativeStringLayout,
} from "./string-layouts.js";
import { buildFlatStringView } from "./string-substring-body.js";

import { buildAsciiRadixReduction } from "./ascii-radix-reduction.js";
import { buildTriviaOptionGuards, buildTriviaStep } from "./scan-proven-trivia.js";

interface CursorOperands {
  readonly kernel: BuiltinFunctionPrototypeOperands;
  readonly strings: NativeStringLayout;
  readonly stringPrototype: number;
  readonly guardedStringMethods: boolean;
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
  | { kind: "radix"; undefinedGlobal: number }
  | { kind: "methods"; methodBag: number }
  | { kind: "word"; methodBag: number; slice: FuncHandle; sliceKey: readonly NeutralInstr[] }
  | {
      kind: "word-entry";
      methodBag: number;
      slice: FuncHandle;
      sliceKey: readonly NeutralInstr[];
      falseValue: readonly NeutralInstr[];
    }
  | {
      kind: "dispatch";
      methodBag: number;
      toBoolean: FuncHandle;
      boxedBoolean: number;
      falseGlobal?: number;
      undefinedGlobal: number;
    }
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
  checkDescriptor: (local: number, writable: boolean, depth: number) => NeutralInstr[],
  key: readonly NeutralInstr[],
  getter: FuncHandle,
  depth = 0,
): NeutralInstr[] {
  const { objectTypeIdx: obj, entryTypeIdx: entry } = d.kernel;
  return [
    { op: "global.get", index: d.stringPrototype },
    { op: "value.to_object" },
    cast(obj),
    ...structuredClone(key),
    call(d.kernel.findOrdinary),
    set(property),
    ...checkDescriptor(property, false, depth),
    get(property),
    field(entry, PROP_ENTRY_FIELD.value),
    { op: "value.from_object" },
    call(getter),
    call(d.kernel.sameValue),
    { op: "i32.eqz" },
    miss(depth),
  ];
}

export function matchBitmap(character: number, first: number): NeutralInstr[] {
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
  if (kind === "radix") return { accepted: 0, firstLocal: 6 };
  if (kind === "dispatch") return { accepted: ASCII_TOKEN_REGION_BITMAP, firstLocal: ASCII_TOKEN_REGION_PARAMETERS };
  if (kind === "word-entry") return { accepted: ASCII_WORD_ENTRY_BITMAP, firstLocal: ASCII_WORD_ENTRY_PARAMETERS };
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
  kind: Exclude<CursorMode["kind"], "dispatch" | "radix">,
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
  const exits = kind === "word-entry" ? ASCII_WORD_ENTRY_BITMAP + 4 : exitBitmap(kind);
  const count: NeutralInstr[] = [get(cursor), get(start), { op: "i32.sub" }];
  if (kind === "word" || kind === "word-entry")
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
  const radix = input + 1;
  const digit = input + 2;
  const last = input + 3;
  const total = input + 4;
  const end = input + 5;
  const fixed = input + 6;
  const context = input + 1;
  const wordFlag = input + 1;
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
    ...(mode.kind === "radix"
      ? [
          ...["radix", "digit", "last"].map((name) => ({ name, type: i32 })),
          { name: "total", type: { kind: "i64" } as const },
          { name: "end", type: i32 },
          { name: "fixed", type: i32 },
        ]
      : []),
    ...(mode.kind === "word-entry"
      ? [
          { name: "wordFlag", type: ref(entry) },
          { name: "options", type: ref(obj) },
        ]
      : []),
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
    wordFlag,
    dispatchOptions,
    destination,
    terminator,
    radix,
    digit,
    last,
    total,
    end,
    fixed,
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
  punctuationProof: readonly NeutralInstr[],
): NeutralInstr[] {
  const { position, cursor, start, length, character, destination } = frame;
  const publishStart = writePosition(entry, destination, cursor);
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
          body: [...proof, { op: "block", blockType: empty, body: [scan] }, { op: "br", depth: 1 }],
        },
        { op: "br", depth: 1 },
      ],
      else: [...read, tee(character), n(ASCII_TOKEN_REGION_WORD), { op: "i32.ge_u" }, miss(1)],
    },
    // Both destinations are still live writable data. No user operation runs
    // between the skip and the punctuation proof. The hit publishes only the
    // final cursor; the ordinary dispatch receives the skipped position.
    punctuationDispatch(character, punctuationProof, [
      ...publishStart,
      ...writePosition(entry, position, cursor, [n(1), { op: "i32.add" }]),
    ]),
    get(cursor),
    get(start),
    { op: "i32.ne" },
    { op: "if", blockType: empty, then: writePosition(entry, position, cursor) },
    ...publishStart,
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
  verifyMethod: (key: readonly NeutralInstr[], getter: FuncHandle) => NeutralInstr[],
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
      block: [...verifySourceMethod(mode.methodBag, 8, 9), ...verifyMethod(mode.indexOfKey, mode.indexOf)],
    },
  );
}

function cursorOperations(d: CursorOperands, mode: CursorMode, frame: ReturnType<typeof cursorLocals>) {
  const k = d.kernel;
  const { nativeStrDataTypeIdx } = d.strings;
  const { objectTypeIdx: obj, entryTypeIdx: entry } = k;
  const { raw, receiver, parent, property, position, data, cursor, length, offset, character, terminator, locals } =
    frame;
  const find = (base: number, key: number): NeutralInstr[] => [
    get(base),
    { op: "object.non_null" },
    get(key),
    call(k.findOrdinary),
  ];
  const cursorArgument = (field: AsciiTokenRegionField, existingIndex: number) =>
    mode.kind === "dispatch" ? asciiTokenRegionOperand(field) : existingIndex;
  const checkDescriptor = (local: number, writable = false, depth = 0): NeutralInstr[] => [
    get(local),
    { op: "object.is_null" },
    miss(depth),
    ...maskOwnDataEntryFlags(entry, local, writable),
    n(writable ? flags.writable : 0),
    { op: "i32.ne" },
    miss(depth),
  ];
  const stringProofLocal = cursorOperands(mode.kind).firstLocal + locals.length;
  const prototype: NeutralInstr[] = [
    { op: "global.get", index: d.stringPrototype },
    { op: "value.to_object" },
    cast(obj),
  ];
  // The method subset is seeded by the linked realm. The guard covers own
  // writes, and the parent check covers a changed prototype link.
  const stringProof: NeutralInstr[] = d.guardedStringMethods
    ? [
        { op: "global.get", index: k.state },
        n(BUILTIN_REALM_INITIALIZED),
        { op: "i32.eq" },
        {
          op: "if",
          blockType: { kind: "val", type: i32 },
          then: [
            ...prototype,
            field(obj, OBJECT_FIELD.flags),
            n(BUILTIN_GUARDED_FLAG),
            { op: "i32.and" },
            { op: "i32.eqz" },
            { op: "i32.eqz" },
            ...prototype,
            field(obj, OBJECT_FIELD.proto),
            { op: "global.get", index: k.objectPrototype },
            { op: "value.to_object" },
            cast(obj),
            { op: "object.same" },
            { op: "i32.and" },
          ],
          else: [n(0)],
        },
        set(stringProofLocal),
      ]
    : [];
  if (d.guardedStringMethods) locals.push({ name: "originalStringMethods", type: i32 });
  const verifyMethod = (key: readonly NeutralInstr[], getter: FuncHandle): NeutralInstr[] =>
    d.guardedStringMethods
      ? [
          {
            op: "block",
            blockType: empty,
            body: [get(stringProofLocal), miss(), ...verifyStringMethod(d, property, checkDescriptor, key, getter, 1)],
          },
        ]
      : verifyStringMethod(d, property, checkDescriptor, key, getter);

  const verifySourceMethod = (methodBag: number, key: number, source: number, depth = 0): NeutralInstr[] => [
    ...find(receiver, key),
    tee(property),
    { op: "object.is_null" },
    {
      op: "if",
      blockType: empty,
      then: [
        get(parent),
        { op: "object.is_null" },
        miss(depth + 1),
        get(parent),
        field(obj, OBJECT_FIELD.flags),
        miss(depth + 1),
        ...find(parent, key),
        set(property),
      ],
    },
    ...checkDescriptor(property, false, depth),
    get(property),
    field(entry, PROP_ENTRY_FIELD.value),
    tee(raw),
    test(k.rootTypeIdx),
    { op: "i32.eqz" },
    miss(depth),
    get(raw),
    cast(k.rootTypeIdx),
    field(k.rootTypeIdx, CLOSURE_BAG_FIELD_IDX),
    { op: "value.to_object" },
    tee(raw),
    test(methodBag),
    { op: "i32.eqz" },
    miss(depth),
    get(raw),
    cast(methodBag),
    field(methodBag, ASCII_METHOD_IDENTITY_FIELD),
    get(source),
    call(k.sameValue),
    { op: "i32.eqz" },
    miss(depth),
  ];
  const triviaStep =
    mode.kind === "trivia"
      ? triviaAtCursor(d, mode, frame, find, checkDescriptor, verifySourceMethod, verifyMethod)
      : [];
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
  const ordinaryOperand = (local: number, depth = 0): NeutralInstr[] => [
    tee(raw),
    test(obj),
    { op: "i32.eqz" },
    miss(depth),
    get(raw),
    cast(obj),
    tee(local),
    field(obj, OBJECT_FIELD.flags),
    miss(depth),
  ];
  const checkedEntry = (base: number, key: number, to: number, writable = false, depth = 0): NeutralInstr[] => [
    ...find(base, key),
    set(to),
    ...checkDescriptor(to, writable, depth),
  ];
  const readData = (base: number, key: number, depth = 0): NeutralInstr[] => [
    ...checkedEntry(base, key, property, false, depth),
    get(property),
    field(entry, PROP_ENTRY_FIELD.value),
  ];
  const falsy = (base: number, key: number, proof: Extract<CursorMode, { kind: "dispatch" }>): NeutralInstr[] => {
    const same = (index: number): NeutralInstr[] => [
      get(raw),
      cast(COMPARABLE_OBJECT),
      { op: "global.get", index },
      { op: "object.same" },
      miss(1),
    ];
    // Only the checked data payload is inspected. Every other representation
    // uses ToBoolean on that same value; descriptor misses still resume in JS.
    const booleanPayload: NeutralInstr[] =
      proof.falseGlobal !== undefined
        ? []
        : [
            get(raw),
            test(proof.boxedBoolean),
            {
              op: "if",
              blockType: empty,
              then: [get(raw), cast(proof.boxedBoolean), field(proof.boxedBoolean, 0), miss(2), { op: "br", depth: 1 }],
            },
          ];
    return [
      ...readData(base, key),
      set(raw),
      {
        op: "block",
        blockType: empty,
        body: [
          ...booleanPayload,
          get(raw),
          test(COMPARABLE_OBJECT),
          {
            op: "if",
            blockType: empty,
            then: [...(proof.falseGlobal === undefined ? [] : same(proof.falseGlobal)), ...same(proof.undefinedGlobal)],
          },
          get(raw),
          { op: "value.from_object" },
          call(proof.toBoolean),
          miss(1),
        ],
      },
    ];
  };

  return {
    find,
    cursorArgument,
    stringProof,
    verifyMethod,
    verifySourceMethod,
    charAtCursor,
    scan,
    publish,
    ordinaryOperand,
    checkedEntry,
    readData,
    falsy,
  };
}

/** A checked String/data prefix. The source planner supplies closed method bodies and a pure ASCII predicate. */
export function buildAdvanceAsciiPrefixDefinition(d: CursorOperands, mode: CursorMode): BuiltinFunctionDefinition {
  const k = d.kernel;
  const { anyStrTypeIdx, nativeStrTypeIdx } = d.strings;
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
    wordFlag,
    dispatchOptions,
    destination,
    terminator,
    locals,
  } = frame;

  const {
    find,
    cursorArgument,
    stringProof,
    verifyMethod,
    verifySourceMethod,
    charAtCursor,
    scan,
    publish,
    ordinaryOperand,
    checkedEntry,
    readData,
    falsy,
  } = cursorOperations(d, mode, frame);
  const wordEntryGuards: NeutralInstr[] =
    mode.kind === "word-entry"
      ? [
          ...checkedEntry(receiver, ASCII_WORD_ENTRY_FLAG, wordFlag, true),
          get(ASCII_WORD_ENTRY_METHOD_PROOF),
          n(ASCII_WORD_ENTRY_OPTIONS_PROVED),
          { op: "i32.and" },
          { op: "i32.eqz" },
          {
            op: "if",
            blockType: empty,
            then: [
              ...readData(receiver, ASCII_WORD_ENTRY_OPTIONS, 1),
              ...ordinaryOperand(dispatchOptions, 1),
              ...readData(dispatchOptions, ASCII_WORD_ENTRY_VERSION, 1),
              test(SMALL_INTEGER),
              { op: "i32.eqz" },
              miss(1),
            ],
          },
        ]
      : [];
  const commitWordFlag: NeutralInstr[] =
    mode.kind === "word-entry"
      ? [get(wordFlag), ...mode.falseValue, { op: "record.set", type: entry, field: PROP_ENTRY_FIELD.value }]
      : [];
  const dispatchGuards: NeutralInstr[] =
    mode.kind === "dispatch"
      ? [
          ...checkedEntry(receiver, asciiTokenRegionOperand("start"), destination, true),
          ...readData(receiver, asciiTokenRegionOperand("options")),
          ...ordinaryOperand(dispatchOptions),
          ...falsy(dispatchOptions, asciiTokenRegionOperand("locations"), mode),
          get(asciiTokenRegionOperand("context")),
          { op: "value.to_object" },
          ...ordinaryOperand(context),
          ...falsy(context, asciiTokenRegionOperand("override"), mode),
          ...readData(dispatchOptions, asciiTokenRegionOperand("version")),
          test(SMALL_INTEGER),
          { op: "i32.eqz" },
          miss(),
        ]
      : [];
  const sourceMethods = (methodBag: number, depth = 0): NeutralInstr[] => [
    ...verifySourceMethod(methodBag, cursorArgument("forward", 3), cursorArgument("forwardSource", 4), depth),
    ...verifySourceMethod(methodBag, cursorArgument("reader", 5), cursorArgument("readerSource", 6), depth),
  ];
  const positionKey = cursorArgument("position", 1);
  const inputKey = cursorArgument("input", 2);
  const readPosition: NeutralInstr[] = [get(position), field(entry, PROP_ENTRY_FIELD.value)];
  const saveCursor: NeutralInstr[] = [cast(SMALL_INTEGER), { op: "integer.unbox" }, tee(start), tee(cursor)];
  const saveInput: NeutralInstr[] = [cast(anyStrTypeIdx), tee(input), field(anyStrTypeIdx, 0), tee(length)];
  const directFlat = mode.kind === "dispatch" || mode.kind === "radix";
  const readInputLength = (depth: number): NeutralInstr[] => {
    const checked: NeutralInstr[] = [
      directFlat ? get(raw) : tee(raw),
      test(anyStrTypeIdx),
      { op: "i32.eqz" },
      miss(depth + (directFlat ? 1 : 0)),
      get(raw),
      ...saveInput,
    ];
    if (!directFlat) return checked;
    // A flat (including sliced or hashed) string already owns the immutable
    // length, offset and data that flatten would return.
    return [
      tee(raw),
      test(nativeStrTypeIdx),
      {
        op: "if",
        blockType: { kind: "val", type: i32 },
        then: [get(raw), cast(nativeStrTypeIdx), tee(flat), field(nativeStrTypeIdx, NATIVE_STR_FIELD_LEN), tee(length)],
        else: checked,
      },
    ];
  };
  const flattenInput: NeutralInstr[] = [get(input), { op: "object.non_null" }, call(d.flatten), set(flat)];
  const checkedCursor = (depth = 0): NeutralInstr[] => [
    ...checkedEntry(receiver, positionKey, position, true, depth),
    ...readPosition,
    tee(raw),
    test(SMALL_INTEGER),
    { op: "i32.eqz" },
    miss(depth),
    get(raw),
    ...saveCursor,
    n(0),
    { op: "i32.lt_s" },
    miss(depth),
    ...readData(receiver, inputKey, depth),
    ...readInputLength(depth),
    n(0x3fffffff),
    { op: "i32.gt_u" },
    miss(depth),
    get(start),
    get(length),
    { op: "i32.ge_u" },
    miss(depth),
  ];
  const cursorEntry: NeutralInstr[] =
    mode.kind === "word-entry"
      ? [
          get(ASCII_WORD_ENTRY_METHOD_PROOF),
          {
            op: "if",
            blockType: empty,
            then: [
              // Live lookup still handles an unbound or retired vector. The
              // dispatch proof certifies these exact own data properties.
              ...find(receiver, positionKey),
              tee(position),
              { op: "object.is_null" },
              miss(1),
              ...readPosition,
              ...saveCursor,
              { op: "drop" },
              ...find(receiver, inputKey),
              tee(property),
              { op: "object.is_null" },
              miss(1),
              get(property),
              field(entry, PROP_ENTRY_FIELD.value),
              ...saveInput,
              { op: "drop" },
            ],
            else: [...checkedCursor(1), ...sourceMethods(mode.methodBag, 1)],
          },
        ]
      : checkedCursor();
  const answer: NeutralInstr[] =
    mode.kind === "radix"
      ? buildAsciiRadixReduction(frame, charAtCursor, publish, mode.undefinedGlobal)
      : mode.kind === "dispatch"
        ? dispatchCursor(
            frame,
            entry,
            charAtCursor,
            [
              ...falsy(context, asciiTokenRegionOperand("preserve"), mode),
              ...verifySourceMethod(
                mode.methodBag,
                asciiTokenRegionOperand("skip"),
                asciiTokenRegionOperand("skipSource"),
              ),
            ],
            verifySourceMethod(
              mode.methodBag,
              asciiTokenRegionOperand("other"),
              asciiTokenRegionOperand("otherSource"),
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
              mode.kind === "word" || mode.kind === "word-entry"
                ? [
                    ...verifyMethod(mode.sliceKey, mode.slice),
                    ...commitWordFlag,
                    ...publish,
                    ...buildFlatStringView(nativeStrTypeIdx, start, cursor, offset, [get(data)]),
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
          ...cursorEntry,
          ...(mode.kind === "terminator" ? readTerminator(raw, terminator) : []),
          ...(mode.kind === "word" ? checkWordInputs(anyStrTypeIdx, raw, start) : []),
          // Preserve the source's lookup protocol. Checking a live data descriptor never invokes an accessor.
          ...wordEntryGuards,
          ...dispatchGuards,
          ...(mode.kind === "methods" || mode.kind === "word" || mode.kind === "dispatch"
            ? sourceMethods(mode.methodBag)
            : []),
          ...(mode.kind === "dispatch"
            ? verifySourceMethod(
                mode.methodBag,
                asciiTokenRegionOperand("dispatch"),
                asciiTokenRegionOperand("dispatchSource"),
              )
            : []),
          ...stringProof,
          ...verifyMethod(d.charCodeAtKey, d.charCodeAt),
          // Non-flat input is materialized at the original point, after the
          // method checks. The input descriptor was read exactly once.
          ...(directFlat
            ? ([
                get(flat),
                { op: "object.is_null" },
                { op: "if", blockType: empty, then: flattenInput },
              ] satisfies NeutralInstr[])
            : flattenInput),
          get(flat),
          field(nativeStrTypeIdx, NATIVE_STR_FIELD_DATA),
          set(data),
          get(flat),
          field(nativeStrTypeIdx, NATIVE_STR_FIELD_OFF),
          set(offset),
          ...answer,
          { op: "return" },
        ],
      },
      mode.kind === "word" || mode.kind === "word-entry"
        ? { op: "value.null" }
        : mode.kind === "radix"
          ? { op: "f64.const", value: -1 }
          : n(mode.kind === "dispatch" ? -1 : 0),
    ],
  };
}

/** Read two UTF-16 code units after a single pure receiver and method proof.
 * -1 also declines the ambiguous packed pair (both units 0xffff). A bounds
 * miss leaves NaN production, receiver access and call ordering to JS. */
export function buildScannerLookaheadDefinition(d: CursorOperands): BuiltinFunctionDefinition {
  const { objectTypeIdx: object, entryTypeIdx: entry } = d.kernel;
  const { nativeStrTypeIdx: string, nativeStrDataTypeIdx: dataType } = d.strings;
  const raw = 5,
    receiver = 6,
    property = 7,
    cursor = 8,
    flat = 9,
    data = 10,
    offset = 11,
    length = 12;
  const nullable = (typeIdx: number) => ({ kind: "ref_null" as const, typeIdx });
  const checkDescriptor = (local: number, _writable = false, depth = 0): NeutralInstr[] => [
    get(local),
    { op: "object.is_null" },
    miss(depth),
    ...maskOwnDataEntryFlags(entry, local),
    miss(depth),
  ];
  const readField = (key: number): NeutralInstr[] => [
    get(receiver),
    { op: "object.non_null" },
    get(key),
    call(d.kernel.findOrdinary),
    set(property),
    ...checkDescriptor(property),
    get(property),
    field(entry, PROP_ENTRY_FIELD.value),
    tee(raw),
  ];
  const fastMethod = [
    { op: "global.get", index: d.stringPrototype } as const,
    { op: "value.to_object" } as const,
    cast(object),
  ];
  const originalMethod: NeutralInstr[] = d.guardedStringMethods
    ? [
        ...fastMethod,
        field(object, OBJECT_FIELD.flags),
        n(BUILTIN_GUARDED_FLAG),
        { op: "i32.and" },
        { op: "i32.eqz" },
        { op: "i32.eqz" },
        ...fastMethod,
        field(object, OBJECT_FIELD.proto),
        { op: "global.get", index: d.kernel.objectPrototype },
        { op: "value.to_object" },
        cast(object),
        { op: "object.same" },
        { op: "i32.and" },
        { op: "i32.eqz" },
        {
          op: "if",
          blockType: empty,
          then: verifyStringMethod(d, property, checkDescriptor, d.charCodeAtKey, d.charCodeAt, 1),
        },
      ]
    : verifyStringMethod(d, property, checkDescriptor, d.charCodeAtKey, d.charCodeAt);
  const index = (delta: number): NeutralInstr[] => [get(cursor), get(delta), { op: "i32.add" }];
  const valid = (delta: number): NeutralInstr[] => [
    get(delta),
    n(8),
    { op: "i32.gt_u" },
    miss(),
    ...index(delta),
    get(length),
    { op: "i32.ge_u" },
    miss(),
  ];
  const unit = (delta: number): NeutralInstr[] => [
    get(data),
    get(offset),
    ...index(delta),
    { op: "i32.add" },
    { op: "sequence.get_unsigned", type: dataType },
  ];
  return {
    locals: [
      { name: "raw", type: { kind: "anyref" } },
      { name: "receiver", type: nullable(object) },
      { name: "descriptor", type: nullable(entry) },
      { name: "cursor", type: i32 },
      { name: "flat", type: nullable(string) },
      { name: "data", type: nullable(dataType) },
      { name: "offset", type: i32 },
      { name: "length", type: i32 },
    ],
    body: [
      {
        op: "block",
        blockType: empty,
        body: [
          { op: "global.get", index: d.kernel.state },
          n(BUILTIN_REALM_INITIALIZED),
          { op: "i32.ne" },
          miss(),
          get(0),
          { op: "value.to_object" },
          tee(raw),
          test(object),
          { op: "i32.eqz" },
          miss(),
          get(raw),
          cast(object),
          tee(receiver),
          field(object, OBJECT_FIELD.flags),
          miss(),
          ...readField(2),
          test(string),
          { op: "i32.eqz" },
          miss(),
          get(raw),
          cast(string),
          set(flat),
          ...readField(1),
          test(SMALL_INTEGER),
          { op: "i32.eqz" },
          miss(),
          get(raw),
          cast(SMALL_INTEGER),
          { op: "integer.unbox" },
          tee(cursor),
          n(0),
          { op: "i32.lt_s" },
          miss(),
          get(flat),
          field(string, NATIVE_STR_FIELD_LEN),
          set(length),
          ...valid(3),
          ...valid(4),
          ...originalMethod,
          get(flat),
          field(string, NATIVE_STR_FIELD_DATA),
          set(data),
          get(flat),
          field(string, NATIVE_STR_FIELD_OFF),
          set(offset),
          ...unit(3),
          ...unit(4),
          n(16),
          { op: "i32.shl" },
          { op: "i32.or" },
          { op: "return" },
        ],
      },
      n(-1),
    ],
  };
}
