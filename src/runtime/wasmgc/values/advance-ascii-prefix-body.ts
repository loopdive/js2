// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  ASCII_TOKEN_REGION_BITMAP,
  ASCII_TOKEN_REGION_CONSUME,
  ASCII_TOKEN_REGION_EXIT,
  ASCII_TOKEN_REGION_SKIP,
  ASCII_TOKEN_REGION_PREVIEW,
  ASCII_TOKEN_REGION_PREVIEW_BITMAP,
  ASCII_TOKEN_REGION_PARAMETERS,
  ASCII_TOKEN_REGION_PUNCTUATION,
  ASCII_TOKEN_REGION_PUNCTUATION_BITMAP,
  ASCII_TOKEN_REGION_WORD,
  ASCII_TOKEN_REGION_WORD_SHIFT,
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
import { type NeutralInstr, SMALL_INTEGER } from "../../../wasm/model/neutral-instructions.js";
import { BUILTIN_REALM_INITIALIZED, type BuiltinFunctionDefinition } from "./builtin-function-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { maskOwnDataEntryFlags } from "./ordinary-object-descriptor-common.js";
import {
  NATIVE_STR_FIELD_DATA,
  NATIVE_STR_FIELD_LEN,
  NATIVE_STR_FIELD_OFF,
  type NativeStringLayout,
} from "./string-layouts.js";
import {
  localGet as get,
  localSet as set,
  localTee as tee,
  i32Const as n,
  objectIs,
  objectAs,
  recordGet,
  recordSet,
} from "./emit-idioms.js";
import { buildFlatStringView } from "./string-substring-body.js";
import {
  call,
  checkFalsy,
  checkSourceMethod,
  checkStringMethod,
  type CursorChecks,
  cursorChecks,
  type CursorOperands,
  empty,
  i32,
  miss,
  originalStringMethods,
  originalStringPrototype,
  verifyStringMethod,
} from "./ascii-cursor-checks.js";
import { buildAsciiRadixReduction } from "./ascii-radix-reduction.js";
import { buildTriviaOptionGuards, buildTriviaStep } from "./scan-proven-trivia.js";

export type CursorMode =
  | { kind: "radix"; undefinedGlobal: number }
  | { kind: "methods"; methodBag: number }
  | {
      kind: "word";
      methodBag: number;
      slice: FuncHandle;
      sliceKey: readonly NeutralInstr[];
    }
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

type ModeOf<K extends CursorMode["kind"]> = Extract<CursorMode, { kind: K }>;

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
    objectIs(stringType),
    { op: "i32.eqz" },
    miss(),
    get(raw),
    objectAs(stringType),
    recordGet(stringType, 0),
    miss(),
    get(8),
    { op: "value.to_object" },
    tee(raw),
    objectIs(SMALL_INTEGER),
    { op: "i32.eqz" },
    miss(),
    get(raw),
    objectAs(SMALL_INTEGER),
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
function cursorLocals(d: CursorOperands, mode: CursorMode) {
  const { anyStrTypeIdx, nativeStrTypeIdx, nativeStrDataTypeIdx } = d.strings;
  const { objectTypeIdx: obj, entryTypeIdx: entry } = d.kernel;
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
  const originalMethods = d.guardedStringMethods ? first + locals.length : undefined;
  if (originalMethods !== undefined) locals.push({ name: "originalStringMethods", type: i32 });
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
    originalMethods,
    locals,
  };
}
type CursorFrame = ReturnType<typeof cursorLocals>;

function readCodeUnit(
  data: number,
  offset: number,
  cursor: number,
  nativeStrDataTypeIdx: number,
  checked = false,
): NeutralInstr[] {
  return [
    get(data),
    get(offset),
    get(cursor),
    { op: "i32.add" },
    {
      op: "sequence.get_unsigned",
      type: nativeStrDataTypeIdx,
      ...(checked ? { inBounds: true } : {}),
    },
  ];
}

function readTerminator(raw: number, terminator: number): NeutralInstr[] {
  return [
    get(3),
    { op: "value.to_object" },
    tee(raw),
    objectIs(SMALL_INTEGER),
    { op: "i32.eqz" },
    miss(),
    get(raw),
    objectAs(SMALL_INTEGER),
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
  frame: CursorFrame,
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
  mode: ModeOf<"trivia">,
  frame: CursorFrame,
  checks: CursorChecks,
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
        find: checks.find,
        checkDescriptor: checks.checkDescriptor,
      }),
      line: checkSourceMethod(d.kernel, frame, checks, mode.methodBag, 6, 7),
      block: [
        ...checkSourceMethod(d.kernel, frame, checks, mode.methodBag, 8, 9),
        ...checkStringMethod(d, frame, checks, mode.indexOfKey, mode.indexOf),
      ],
    },
  );
}

/** The operands every mode but `dispatch` takes in the same place. */
const PREFIX_OPERANDS = {
  receiver: 0,
  position: 1,
  input: 2,
  forward: 3,
  forwardSource: 4,
  reader: 5,
  readerSource: 6,
} as const;
const cursorOperand = (kind: CursorMode["kind"], field: keyof typeof PREFIX_OPERANDS): number =>
  kind === "dispatch" ? asciiTokenRegionOperand(field) : PREFIX_OPERANDS[field];

/** The scanner's two methods that move the cursor and read at it. */
function checkCursorMethods(
  k: BuiltinFunctionPrototypeOperands,
  { kind, methodBag }: ModeOf<"methods" | "word" | "word-entry" | "dispatch">,
  frame: CursorFrame,
  checks: CursorChecks,
  depth = 0,
): NeutralInstr[] {
  const check = (method: "forward" | "reader", source: "forwardSource" | "readerSource"): NeutralInstr[] =>
    checkSourceMethod(k, frame, checks, methodBag, cursorOperand(kind, method), cursorOperand(kind, source), depth);
  return [...check("forward", "forwardSource"), ...check("reader", "readerSource")];
}

/** These modes read a flat (including sliced or hashed) string in place: it already owns the immutable length, offset
 * and data that flatten would return. */
const readsFlatInput = (kind: CursorMode["kind"]): boolean => kind === "dispatch" || kind === "radix";

/** The position on the stack in `start` and `cursor`. */
const saveCursor = ({ start, cursor }: CursorFrame): NeutralInstr[] => [
  objectAs(SMALL_INTEGER),
  { op: "integer.unbox" },
  tee(start),
  tee(cursor),
];
/** The string on the stack in `input`, and its length in `length`. */
const saveInput = ({ input, length }: CursorFrame, anyStr: number): NeutralInstr[] => [
  objectAs(anyStr),
  tee(input),
  recordGet(anyStr, 0),
  tee(length),
];

/** The value on the stack is a string. Pushes its length. */
function checkInput(
  { anyStrTypeIdx, nativeStrTypeIdx }: NativeStringLayout,
  kind: CursorMode["kind"],
  frame: CursorFrame,
  depth: number,
): NeutralInstr[] {
  const { raw, flat, length } = frame;
  const inPlace = readsFlatInput(kind);
  const checked: NeutralInstr[] = [
    inPlace ? get(raw) : tee(raw),
    objectIs(anyStrTypeIdx),
    { op: "i32.eqz" },
    miss(depth + (inPlace ? 1 : 0)),
    get(raw),
    ...saveInput(frame, anyStrTypeIdx),
  ];
  if (!inPlace) return checked;
  return [
    tee(raw),
    objectIs(nativeStrTypeIdx),
    {
      op: "if",
      blockType: { kind: "val", type: i32 },
      then: [
        get(raw),
        objectAs(nativeStrTypeIdx),
        tee(flat),
        recordGet(nativeStrTypeIdx, NATIVE_STR_FIELD_LEN),
        tee(length),
      ],
      else: checked,
    },
  ];
}

/** The receiver's writable position lies in its input string. */
function checkCursor(
  d: CursorOperands,
  kind: CursorMode["kind"],
  frame: CursorFrame,
  { checkedEntry, readData }: CursorChecks,
  depth = 0,
): NeutralInstr[] {
  const { raw, receiver, position, start, length } = frame;
  return [
    ...checkedEntry(receiver, cursorOperand(kind, "position"), position, true, depth),
    get(position),
    recordGet(d.kernel.entryTypeIdx, PROP_ENTRY_FIELD.value),
    tee(raw),
    objectIs(SMALL_INTEGER),
    { op: "i32.eqz" },
    miss(depth),
    get(raw),
    ...saveCursor(frame),
    n(0),
    { op: "i32.lt_s" },
    miss(depth),
    ...readData(receiver, cursorOperand(kind, "input"), depth),
    ...checkInput(d.strings, kind, frame, depth),
    n(0x3fffffff),
    { op: "i32.gt_u" },
    miss(depth),
    get(start),
    get(length),
    { op: "i32.ge_u" },
    miss(depth),
  ];
}

/** A word entry the dispatch proof already covers skips the checks of the cursor and its methods. */
function enterWord(
  d: CursorOperands,
  mode: ModeOf<"word-entry">,
  frame: CursorFrame,
  checks: CursorChecks,
): NeutralInstr[] {
  const { receiver, position, property } = frame;
  const value = () => recordGet(d.kernel.entryTypeIdx, PROP_ENTRY_FIELD.value);
  return [
    get(ASCII_WORD_ENTRY_METHOD_PROOF),
    {
      op: "if",
      blockType: empty,
      then: [
        // Live lookup still handles an unbound or retired vector. The
        // dispatch proof certifies these exact own data properties.
        ...checks.find(receiver, PREFIX_OPERANDS.position),
        tee(position),
        { op: "object.is_null" },
        miss(1),
        get(position),
        value(),
        ...saveCursor(frame),
        { op: "drop" },
        ...checks.find(receiver, PREFIX_OPERANDS.input),
        tee(property),
        { op: "object.is_null" },
        miss(1),
        get(property),
        value(),
        ...saveInput(frame, d.strings.anyStrTypeIdx),
        { op: "drop" },
      ],
      else: [...checkCursor(d, mode.kind, frame, checks, 1), ...checkCursorMethods(d.kernel, mode, frame, checks, 1)],
    },
  ];
}

function checkWordEntry(
  { receiver, wordFlag, dispatchOptions }: CursorFrame,
  { checkedEntry, readData, ordinaryOperand }: CursorChecks,
): NeutralInstr[] {
  return [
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
        objectIs(SMALL_INTEGER),
        { op: "i32.eqz" },
        miss(1),
      ],
    },
  ];
}

function checkDispatch(
  k: BuiltinFunctionPrototypeOperands,
  mode: ModeOf<"dispatch">,
  frame: CursorFrame,
  checks: CursorChecks,
): NeutralInstr[] {
  const { raw, receiver, destination, dispatchOptions, context } = frame;
  const { checkedEntry, readData, ordinaryOperand } = checks;
  const operand = asciiTokenRegionOperand;
  return [
    ...checkedEntry(receiver, operand("start"), destination, true),
    ...readData(receiver, operand("options")),
    ...ordinaryOperand(dispatchOptions),
    ...checkFalsy(mode, raw, checks, dispatchOptions, operand("locations")),
    get(operand("context")),
    { op: "value.to_object" },
    ...ordinaryOperand(context),
    ...checkFalsy(mode, raw, checks, context, operand("override")),
    ...readData(dispatchOptions, operand("version")),
    objectIs(SMALL_INTEGER),
    { op: "i32.eqz" },
    miss(),
    ...checkCursorMethods(k, mode, frame, checks),
    ...checkSourceMethod(k, frame, checks, mode.methodBag, operand("dispatch"), operand("dispatchSource")),
  ];
}

/** What a mode proves besides the cursor. Preserve the source's lookup protocol. Checking a live data descriptor never
 * invokes an accessor. */
function checkMode(d: CursorOperands, mode: CursorMode, frame: CursorFrame, checks: CursorChecks): NeutralInstr[] {
  switch (mode.kind) {
    case "terminator":
      return readTerminator(frame.raw, frame.terminator);
    case "word":
      return [
        ...checkWordInputs(d.strings.anyStrTypeIdx, frame.raw, frame.start),
        ...checkCursorMethods(d.kernel, mode, frame, checks),
      ];
    case "word-entry":
      return checkWordEntry(frame, checks);
    case "dispatch":
      return checkDispatch(d.kernel, mode, frame, checks);
    case "methods":
      return checkCursorMethods(d.kernel, mode, frame, checks);
    default:
      return [];
  }
}

/** The input's code units and their offset. Non-flat input is materialized at the original point, after the method
 * checks. The input descriptor was read exactly once. */
function loadInput(d: CursorOperands, kind: CursorMode["kind"], frame: CursorFrame): NeutralInstr[] {
  const { input, flat, data, offset } = frame;
  const { nativeStrTypeIdx } = d.strings;
  const flatten: NeutralInstr[] = [get(input), { op: "object.non_null" }, call(d.flatten), set(flat)];
  return [
    ...(readsFlatInput(kind)
      ? ([get(flat), { op: "object.is_null" }, { op: "if", blockType: empty, then: flatten }] satisfies NeutralInstr[])
      : flatten),
    get(flat),
    recordGet(nativeStrTypeIdx, NATIVE_STR_FIELD_DATA),
    set(data),
    get(flat),
    recordGet(nativeStrTypeIdx, NATIVE_STR_FIELD_OFF),
    set(offset),
  ];
}

/** Advance the cursor over every character the mode accepts. */
function scanAccepted(
  d: CursorOperands,
  mode: CursorMode,
  frame: CursorFrame,
  checks: CursorChecks,
  charAtCursor: readonly NeutralInstr[],
): NeutralInstr {
  const { cursor, length, character, terminator } = frame;
  const step: NeutralInstr[] = [
    get(cursor),
    get(length),
    { op: "i32.ge_u" },
    miss(1),
    ...charAtCursor,
    tee(character),
    ...(mode.kind === "trivia" ? triviaAtCursor(d, mode, frame, checks) : []),
    n(128),
    { op: "i32.ge_u" },
    miss(1),
    ...(mode.kind === "terminator"
      ? ([get(character), get(terminator), { op: "i32.eq" }, miss(1)] satisfies NeutralInstr[])
      : []),
    ...matchBitmap(character, cursorOperands(mode.kind).accepted),
    { op: "i32.eqz" },
    miss(1),
    get(cursor),
    n(1),
    { op: "i32.add" },
    set(cursor),
    { op: "br", depth: 0 },
  ];
  return { op: "block", blockType: empty, body: [{ op: "loop", blockType: empty, body: step }] };
}

/** The scanned word as a string, after its last check. Only now may the scan write to the receiver. */
function finishWord(
  d: CursorOperands,
  mode: ModeOf<"word" | "word-entry">,
  frame: CursorFrame,
  checks: CursorChecks,
  publish: readonly NeutralInstr[],
): NeutralInstr[] {
  const { start, cursor, offset, data, wordFlag } = frame;
  return [
    ...checkStringMethod(d, frame, checks, mode.sliceKey, mode.slice),
    ...(mode.kind === "word-entry"
      ? [get(wordFlag), ...mode.falseValue, recordSet(d.kernel.entryTypeIdx, PROP_ENTRY_FIELD.value)]
      : []),
    ...publish,
    // Give the slice room for a later computed-key hash without copying its text.
    ...buildFlatStringView(d.strings.nativeStrTypeIdx, start, cursor, offset, [get(data)], d.strings.hashedStrTypeIdx),
    { op: "value.from_object" },
  ];
}

/** Scan from the proved cursor, publish the new position and leave the mode's answer. */
function cursorAnswer(d: CursorOperands, mode: CursorMode, frame: CursorFrame, checks: CursorChecks): NeutralInstr[] {
  const { raw, position, data, cursor, offset, context } = frame;
  const entry = d.kernel.entryTypeIdx;
  // Dispatch checks its first index at entry. Both scans check every next index against the
  // same string's length. Flattening preserves that length and supplies the view's offset.
  const charAtCursor = readCodeUnit(
    data,
    offset,
    cursor,
    d.strings.nativeStrDataTypeIdx,
    mode.kind === "dispatch" || mode.kind === "word-entry",
  );
  const publish = writePosition(entry, position, cursor);
  if (mode.kind === "radix") return buildAsciiRadixReduction(frame, charAtCursor, publish, mode.undefinedGlobal);
  if (mode.kind === "dispatch") {
    const operand = asciiTokenRegionOperand;
    const method = (key: number, source: number): NeutralInstr[] =>
      checkSourceMethod(d.kernel, frame, checks, mode.methodBag, key, source);
    return dispatchCursor(
      frame,
      entry,
      charAtCursor,
      [
        ...checkFalsy(mode, raw, checks, context, operand("preserve")),
        ...method(operand("skip"), operand("skipSource")),
      ],
      [
        ...method(operand("other"), operand("otherSource")),
        // No cursor has been committed. A failed lookahead leaves the
        // punctuation block and uses the existing general character route.
        get(frame.character),
        get(ASCII_TOKEN_REGION_PREVIEW),
        { op: "i32.eq" },
        {
          op: "if",
          blockType: empty,
          then: [
            // Match the native method proof used by the skip reader. Its
            // misses leave the local block, success leaves the enclosing
            // if. Only the miss edge exits punctuation before publication.
            {
              op: "block",
              blockType: empty,
              body: [
                ...method(operand("preview"), operand("previewSource")),
                get(cursor),
                n(1),
                { op: "i32.add" },
                tee(frame.consumed),
                get(frame.length),
                { op: "i32.ge_u" },
                miss(),
                ...readCodeUnit(data, offset, frame.consumed, d.strings.nativeStrDataTypeIdx, true),
                tee(frame.consumed),
                n(128),
                { op: "i32.ge_u" },
                miss(),
                ...matchBitmap(frame.consumed, ASCII_TOKEN_REGION_PREVIEW_BITMAP),
                { op: "i32.eqz" },
                miss(),
                { op: "br", depth: 1 },
              ],
            },
            { op: "br", depth: 1 },
          ],
        },
      ],
    );
  }
  const word = mode.kind === "word" || mode.kind === "word-entry" ? finishWord(d, mode, frame, checks, publish) : [];
  return [scanAccepted(d, mode, frame, checks, charAtCursor), ...finishCursor(mode.kind, { ...frame, publish }, word)];
}

/** The answer of a scan that proved nothing and changed nothing. */
export function asciiCursorMiss(kind: CursorMode["kind"] | "lookahead"): NeutralInstr {
  if (kind === "word" || kind === "word-entry") return { op: "value.null" };
  if (kind === "radix") return { op: "f64.const", value: -1 };
  return n(kind === "dispatch" || kind === "lookahead" ? -1 : 0);
}

/** A checked String/data prefix. The source planner supplies closed method bodies and a pure ASCII predicate. */
export function buildAdvanceAsciiPrefixDefinition(d: CursorOperands, mode: CursorMode): BuiltinFunctionDefinition {
  const frame = cursorLocals(d, mode);
  const checks = cursorChecks(d, frame);
  const { receiver, parent, originalMethods, locals } = frame;
  return {
    locals,
    body: [
      {
        op: "block",
        blockType: empty,
        body: [
          { op: "global.get", index: d.kernel.state },
          n(BUILTIN_REALM_INITIALIZED),
          { op: "i32.ne" },
          miss(),
          get(cursorOperand(mode.kind, "receiver")),
          { op: "value.to_object" },
          ...checks.ordinaryOperand(receiver),
          get(receiver),
          recordGet(d.kernel.objectTypeIdx, OBJECT_FIELD.proto),
          set(parent),
          ...(mode.kind === "word-entry"
            ? enterWord(d, mode, frame, checks)
            : checkCursor(d, mode.kind, frame, checks)),
          ...checkMode(d, mode, frame, checks),
          ...(originalMethods === undefined ? [] : originalStringMethods(d, originalMethods)),
          ...checkStringMethod(d, frame, checks, d.charCodeAtKey, d.charCodeAt),
          ...loadInput(d, mode.kind, frame),
          ...cursorAnswer(d, mode, frame, checks),
          { op: "return" },
        ],
      },
      asciiCursorMiss(mode.kind),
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
  const checkDescriptor = (local: number, depth = 0): NeutralInstr[] => [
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
    recordGet(entry, PROP_ENTRY_FIELD.value),
    tee(raw),
  ];
  const originalMethod: NeutralInstr[] = d.guardedStringMethods
    ? [
        ...originalStringPrototype(d),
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
          objectIs(object),
          { op: "i32.eqz" },
          miss(),
          get(raw),
          objectAs(object),
          tee(receiver),
          recordGet(object, OBJECT_FIELD.flags),
          miss(),
          ...readField(2),
          objectIs(string),
          { op: "i32.eqz" },
          miss(),
          get(raw),
          objectAs(string),
          set(flat),
          ...readField(1),
          objectIs(SMALL_INTEGER),
          { op: "i32.eqz" },
          miss(),
          get(raw),
          objectAs(SMALL_INTEGER),
          { op: "integer.unbox" },
          tee(cursor),
          n(0),
          { op: "i32.lt_s" },
          miss(),
          get(flat),
          recordGet(string, NATIVE_STR_FIELD_LEN),
          set(length),
          ...valid(3),
          ...valid(4),
          ...originalMethod,
          get(flat),
          recordGet(string, NATIVE_STR_FIELD_DATA),
          set(data),
          get(flat),
          recordGet(string, NATIVE_STR_FIELD_OFF),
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
