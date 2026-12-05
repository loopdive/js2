// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { FuncHandle, Instr, LocalDef } from "../../../wasm/model/instructions.js";
import { type BuiltinFunctionDefinition } from "./builtin-function-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { CLOSURE_BAG_FIELD_IDX } from "./closure-layouts.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import { I31_HEAP_TYPE } from "./prototype-receiver-bodies.js";
import { ASCII_METHOD_IDENTITY_FIELD } from "./source-function-object-bodies.js";
import type { NativeStringLayout } from "./string-layouts.js";
import { buildFlatStringView } from "./string-substring-body.js";

interface CursorOperands {
  readonly kernel: BuiltinFunctionPrototypeOperands;
  readonly strings: NativeStringLayout;
  readonly stringPrototype: number;
  readonly charCodeAt: FuncHandle;
  readonly charCodeAtKey: readonly Instr[];
  readonly flatten: FuncHandle;
}
const get = (index: number): Instr => ({ op: "local.get", index });
const set = (index: number): Instr => ({ op: "local.set", index });
const tee = (index: number): Instr => ({ op: "local.tee", index });
const n = (value: number): Instr => ({ op: "i32.const", value });
const call = (funcIdx: FuncHandle): Instr => ({ op: "call", funcIdx });
const test = (typeIdx: number): Instr => ({ op: "ref.test", typeIdx });
const cast = (typeIdx: number): Instr => ({ op: "ref.cast", typeIdx });
const field = (typeIdx: number, fieldIdx: number): Instr => ({
  op: "struct.get",
  typeIdx,
  fieldIdx,
});
const miss = (depth = 0): Instr => ({ op: "br_if", depth });
const empty = { kind: "empty" } as const;
const i32 = { kind: "i32" } as const;
type CursorMode =
  | { kind: "methods"; methodBag: number }
  | { kind: "word"; methodBag: number; slice: FuncHandle; sliceKey: readonly Instr[] }
  | { kind: "switch" };

function verifyStringMethod(
  d: CursorOperands,
  property: number,
  checkDescriptor: (local: number) => Instr[],
  key: readonly Instr[],
  getter: FuncHandle,
): Instr[] {
  const { objectTypeIdx: obj, entryTypeIdx: entry } = d.kernel;
  return [
    { op: "global.get", index: d.stringPrototype },
    { op: "any.convert_extern" },
    cast(obj),
    ...structuredClone(key),
    call(d.kernel.findOrdinary),
    set(property),
    ...checkDescriptor(property),
    get(property),
    field(entry, PROP_ENTRY_FIELD.value),
    { op: "extern.convert_any" },
    call(getter),
    call(d.kernel.sameValue),
    { op: "i32.eqz" },
    miss(),
  ];
}

function matchBitmap(character: number, first: number): Instr[] {
  const bitmapPair = (lower: number, upper: number): Instr[] => [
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
function checkWordInputs(stringType: number, raw: number, start: number): Instr[] {
  return [
    get(7),
    { op: "any.convert_extern" },
    tee(raw),
    test(stringType),
    { op: "i32.eqz" },
    miss(),
    get(raw),
    cast(stringType),
    field(stringType, 0),
    miss(),
    get(8),
    { op: "any.convert_extern" },
    tee(raw),
    test(I31_HEAP_TYPE),
    { op: "i32.eqz" },
    miss(),
    get(raw),
    cast(I31_HEAP_TYPE),
    { op: "i31.get_s" },
    get(start),
    { op: "i32.ne" },
    miss(),
  ];
}

interface CursorFinish {
  readonly start: number;
  readonly cursor: number;
  readonly character: number;
  readonly length: number;
  readonly consumed: number;
  readonly publish: readonly Instr[];
}

function finishCursor(
  kind: CursorMode["kind"],
  { start, cursor, character, length, consumed, publish }: CursorFinish,
  wordResult: readonly Instr[],
): Instr[] {
  const count: Instr[] = [get(cursor), get(start), { op: "i32.sub" }];
  if (kind === "methods") return [...count, tee(consumed), { op: "i32.eqz" }, miss(), ...publish, get(consumed)];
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
          ...matchBitmap(character, 13),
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
    { op: "if", blockType: empty, then: [n(1), { op: "return" }] },
    get(character),
    n(128),
    { op: "i32.lt_u" },
    ...matchBitmap(character, 7),
    { op: "i32.and" },
  ];
}

/** A checked String/data prefix. The source planner supplies closed method bodies and a pure ASCII predicate. */
export function buildAdvanceAsciiPrefixDefinition(d: CursorOperands, mode: CursorMode): BuiltinFunctionDefinition {
  const k = d.kernel;
  const { anyStrTypeIdx, nativeStrTypeIdx, nativeStrDataTypeIdx } = d.strings;
  const { objectTypeIdx: obj, entryTypeIdx: entry } = k;
  const first = mode.kind === "word" ? 17 : 11;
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
  const ref = (typeIdx: number) => ({ kind: "ref_null" as const, typeIdx });
  const locals: LocalDef[] = [
    { name: "value", type: { kind: "anyref" } },
    { name: "ordinaryReceiver", type: ref(obj) },
    { name: "immediatePrototype", type: ref(obj) },
    { name: "descriptor", type: ref(entry) },
    { name: "positionDescriptor", type: ref(entry) },
    { name: "flatString", type: ref(nativeStrTypeIdx) },
    { name: "codeUnits", type: ref(nativeStrDataTypeIdx) },
    ...["start", "cursor", "length", "offset", "character", "consumed"].map((name) => ({ name, type: i32 })),
    { name: "inputString", type: ref(anyStrTypeIdx) },
  ];
  const find = (base: number, key: number): Instr[] => [
    get(base),
    { op: "ref.as_non_null" },
    get(key),
    call(k.findOrdinary),
  ];
  const checkDescriptor = (local: number, writable = false): Instr[] => [
    get(local),
    { op: "ref.is_null" },
    miss(),
    get(local),
    field(entry, PROP_ENTRY_FIELD.flags),
    n(flags.accessor | flags.tombstone | (writable ? flags.writable : 0)),
    { op: "i32.and" },
    n(writable ? flags.writable : 0),
    { op: "i32.ne" },
    miss(),
  ];
  const verifySourceMethod = (methodBag: number, key: number, source: number): Instr[] => [
    ...find(receiver, key),
    tee(property),
    { op: "ref.is_null" },
    {
      op: "if",
      blockType: empty,
      then: [
        get(parent),
        { op: "ref.is_null" },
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
    { op: "any.convert_extern" },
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
  const scan: Instr[] = [
    get(cursor),
    get(length),
    { op: "i32.ge_u" },
    miss(1),
    get(data),
    get(offset),
    get(cursor),
    { op: "i32.add" },
    { op: "array.get_u", typeIdx: nativeStrDataTypeIdx },
    tee(character),
    n(128),
    { op: "i32.ge_u" },
    miss(1),
    ...matchBitmap(character, mode.kind === "word" ? 9 : mode.kind === "methods" ? 7 : 3),
    { op: "i32.eqz" },
    miss(1),
    get(cursor),
    n(1),
    { op: "i32.add" },
    set(cursor),
    { op: "br", depth: 0 },
  ];
  const publish: Instr[] = [
    get(position),
    get(cursor),
    { op: "ref.i31" },
    { op: "struct.set", typeIdx: entry, fieldIdx: PROP_ENTRY_FIELD.value },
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
          get(0),
          { op: "any.convert_extern" },
          tee(raw),
          test(obj),
          { op: "i32.eqz" },
          miss(),
          get(raw),
          cast(obj),
          tee(receiver),
          field(obj, OBJECT_FIELD.flags),
          miss(),
          get(receiver),
          field(obj, OBJECT_FIELD.proto),
          set(parent),
          ...find(receiver, 1),
          set(position),
          ...checkDescriptor(position, true),
          get(position),
          field(entry, PROP_ENTRY_FIELD.value),
          tee(raw),
          test(I31_HEAP_TYPE),
          { op: "i32.eqz" },
          miss(),
          get(raw),
          cast(I31_HEAP_TYPE),
          { op: "i31.get_s" },
          tee(start),
          tee(cursor),
          n(0),
          { op: "i32.lt_s" },
          miss(),
          ...find(receiver, 2),
          set(property),
          ...checkDescriptor(property),
          get(property),
          field(entry, PROP_ENTRY_FIELD.value),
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
          ...(mode.kind === "word" ? checkWordInputs(anyStrTypeIdx, raw, start) : []),
          // Preserve the source's lookup protocol. Checking a live data descriptor never invokes an accessor.
          ...(mode.kind === "methods" || mode.kind === "word"
            ? [...verifySourceMethod(mode.methodBag, 3, 4), ...verifySourceMethod(mode.methodBag, 5, 6)]
            : []),
          ...verifyStringMethod(d, property, checkDescriptor, d.charCodeAtKey, d.charCodeAt),
          get(input),
          { op: "ref.as_non_null" },
          call(d.flatten),
          set(flat),
          get(flat),
          field(nativeStrTypeIdx, 2),
          set(data),
          get(flat),
          field(nativeStrTypeIdx, 1),
          set(offset),
          {
            op: "block",
            blockType: empty,
            body: [{ op: "loop", blockType: empty, body: scan }],
          },
          ...finishCursor(
            mode.kind,
            { start, cursor, character, length, consumed, publish },
            mode.kind === "word"
              ? [
                  ...verifyStringMethod(d, property, checkDescriptor, mode.sliceKey, mode.slice),
                  ...publish,
                  ...buildFlatStringView(nativeStrTypeIdx, start, cursor, offset, [get(data)]),
                  { op: "extern.convert_any" } as const,
                ]
              : [],
          ),
          { op: "return" },
        ],
      },
      mode.kind === "word" ? { op: "ref.null.extern" } : n(0),
    ],
  };
}
