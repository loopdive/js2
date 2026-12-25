// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { ValType, FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralFunction, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  i32Const as i32,
  i32Local,
  ifEmpty,
  increment,
  localGet as get,
  localSet as set,
  nullableRef,
  objectAs,
  objectIs,
  recordGet,
  whileLoopInstrs,
} from "./emit-idioms.js";
import {
  CONS_STR_FIELD_LEFT,
  CONS_STR_FIELD_RIGHT,
  NATIVE_STR_FIELD_LEN,
  type NativeStringLayout,
} from "./string-layouts.js";
import { copyFlat } from "./string-unit-copy.js";

function flattenConsBody(
  layout: NativeStringLayout,
  strDataTypeIdx: number,
  strTypeIdx: number,
  anyStrTypeIdx: number,
  copyTreeIdx: FuncHandle,
  emptyLiteralGlobalIndex: number,
): NeutralInstr[] {
  const consTypeIdx = layout.consStrTypeIdx;
  // (#3673) Interned "" literal — the memoization writes it into `right`.
  const emptyInstrs: NeutralInstr[] = [{ op: "global.get", index: emptyLiteralGlobalIndex }];
  return [
    // (#3673) Memoized-cons fast path: a previously-flattened cons was
    // rewritten in place to (left=flat, right=""). Return the flat left
    // without re-copying. Also catches a natural `x + ""` whose left is
    // already flat.
    { op: "local.get", index: 0 },
    { op: "object.is", type: consTypeIdx },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        // right.len == 0 ?
        { op: "local.get", index: 0 },
        { op: "object.as", type: consTypeIdx },
        { op: "record.get", type: consTypeIdx, field: CONS_STR_FIELD_RIGHT },
        { op: "record.get", type: anyStrTypeIdx, field: NATIVE_STR_FIELD_LEN },
        { op: "i32.eqz" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            // left is flat ?
            { op: "local.get", index: 0 },
            { op: "object.as", type: consTypeIdx },
            { op: "record.get", type: consTypeIdx, field: CONS_STR_FIELD_LEFT },
            { op: "object.is", type: strTypeIdx },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                { op: "local.get", index: 0 },
                { op: "object.as", type: consTypeIdx },
                { op: "record.get", type: consTypeIdx, field: CONS_STR_FIELD_LEFT },
                { op: "object.as", type: strTypeIdx },
                { op: "return" },
              ],
            },
          ],
        },
      ],
    },
    // len = s.len (field 0 of AnyString)
    { op: "local.get", index: 0 },
    { op: "record.get", type: anyStrTypeIdx, field: NATIVE_STR_FIELD_LEN },
    { op: "local.set", index: 1 },
    // buf = sequence.new_default(len)
    { op: "local.get", index: 1 },
    { op: "sequence.new_default", type: strDataTypeIdx },
    { op: "local.set", index: 2 },
    // copy_tree(s, buf, 0)
    { op: "local.get", index: 0 },
    { op: "local.get", index: 2 },
    { op: "i32.const", value: 0 },
    { op: "call", funcIdx: copyTreeIdx },
    { op: "drop" },
    // flat = record.new $HashedString(len, 0, buf, 0) — (#3673 round 9) the
    // memoized flat copy carries an uncomputed (0) hash slot so `__obj_hash`
    // can cache into it on first probe; plain $NativeString when the hashed
    // subtype isn't registered. Subtype of $NativeString — every consumer
    // (incl. the memoized-cons fast path's `object.is`/`object.as`) unchanged.
    { op: "local.get", index: 1 },
    { op: "i32.const", value: 0 },
    { op: "local.get", index: 2 },
    ...(layout.hashedStrTypeIdx >= 0
      ? ([
          { op: "i32.const", value: 0 }, // hash: uncomputed
          { op: "i32.const", value: 0 }, // cacheGen: never populated
          { op: "object.null" }, // cacheOwner
          { op: "object.null" }, // cacheEntry
          { op: "object.null" }, // cacheProps (round 21)
          { op: "record.new", type: layout.hashedStrTypeIdx },
        ] satisfies NeutralInstr[])
      : ([{ op: "record.new", type: strTypeIdx }] satisfies NeutralInstr[])),
    { op: "local.set", index: 3 },
    // (#3673) Memoize: rewrite the cons in place to (left=flat, right="") so
    // the next flatten of this rope takes the fast path above. `len` is
    // untouched (flat.len == s.len).
    { op: "local.get", index: 0 },
    { op: "object.is", type: consTypeIdx },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: 0 },
        { op: "object.as", type: consTypeIdx },
        { op: "local.get", index: 3 },
        { op: "object.non_null" },
        { op: "record.set", type: consTypeIdx, field: CONS_STR_FIELD_LEFT },
        { op: "local.get", index: 0 },
        { op: "object.as", type: consTypeIdx },
        ...emptyInstrs,
        { op: "record.set", type: consTypeIdx, field: CONS_STR_FIELD_RIGHT },
      ],
    },
    // return flat
    { op: "local.get", index: 3 },
    { op: "object.non_null" },
  ];
}
/**
 * Writes the text of `node` to `buf` from `pos` on and answers the position after it.
 *
 * It goes from the end to the front, since a text built piece by piece is a chain of ropes down their left parts: each
 * right part is copied and the chain followed without remembering anything. A right part gives as many code units as
 * the rope's length leaves after its left part, which is less than a growing tail holds (`createTailStringShape`).
 * Where the right part is a rope itself, its left sibling waits on a worklist that doubles when it is full (#1184).
 */
export function buildStringCopyTreeDefinition(
  layout: NativeStringLayout,
  worklistTypeIndex: number,
  utf8Decoder: StringFlattenResources["utf8Decoder"],
): NeutralFunction {
  const utf8Indices = utf8Decoder.kind === "present" ? [layout.utf8StrTypeIdx, layout.utf8StrDataTypeIdx] : [];
  for (const index of utf8Indices)
    if (!Number.isSafeInteger(index) || index < 0)
      throw new Error("native string copy tree: decoder requires UTF8 layout");
  const { nativeStrTypeIdx: flatType, nativeStrDataTypeIdx: dataType, anyStrTypeIdx, consStrTypeIdx } = layout;
  const [NODE, BUF, POS] = [0, 1, 2];
  const [CUR, LEFT, RIGHT, END, LEN, FLAT] = [3, 4, 5, 6, 7, 8];
  const [SOURCE, FROM, CURSOR, WAITING, WAITING_COUNT, GROWN] = [9, 10, 11, 12, 13, 14];
  const length = (node: number): NeutralInstr[] => [get(node), recordGet(anyStrTypeIdx, NATIVE_STR_FIELD_LEN)];
  // A flat form of a UTF-8 string takes its place.
  const decoded = (node: number): NeutralInstr[] =>
    utf8Decoder.kind === "present"
      ? [
          get(node),
          objectIs(layout.utf8StrTypeIdx),
          ifEmpty<NeutralInstr>([
            get(node),
            objectAs(layout.utf8StrTypeIdx),
            { op: "call", funcIdx: utf8Decoder.handle },
            set(node),
          ]),
        ]
      : [];
  /** The first `LEN` code units of the flat string `node`, copied to `END`. */
  const copyUnits = (node: number): NeutralInstr[] => [
    get(node),
    objectAs(flatType),
    set(FLAT),
    ...copyFlat({ strTypeIdx: flatType, strDataTypeIdx: dataType }, FLAT, LEN, {
      data: BUF,
      at: END,
      source: SOURCE,
      from: FROM,
      cursor: CURSOR,
    }),
  ];
  const waitForLeft: NeutralInstr[] = [
    get(WAITING),
    { op: "object.is_null" },
    ifEmpty<NeutralInstr>([i32(16), { op: "sequence.new_default", type: worklistTypeIndex }, set(WAITING)]),
    get(WAITING_COUNT),
    get(WAITING),
    { op: "sequence.length" },
    { op: "i32.ge_u" },
    ifEmpty<NeutralInstr>([
      get(WAITING_COUNT),
      i32(1),
      { op: "i32.shl" },
      { op: "sequence.new_default", type: worklistTypeIndex },
      set(GROWN),
      get(GROWN),
      i32(0),
      get(WAITING),
      i32(0),
      get(WAITING_COUNT),
      { op: "sequence.copy", to: worklistTypeIndex, from: worklistTypeIndex },
      get(GROWN),
      set(WAITING),
    ]),
    get(WAITING),
    get(WAITING_COUNT),
    get(LEFT),
    { op: "sequence.set", type: worklistTypeIndex },
    ...increment(WAITING_COUNT),
  ];
  const side = (field: number, local: number): NeutralInstr[] => [
    get(CUR),
    objectAs(consStrTypeIdx),
    recordGet(consStrTypeIdx, field),
    set(local),
  ];
  // The text of CUR ends at END, and so does that of its right part. The branch repeats the loop around this arm.
  const rope: NeutralInstr[] = [
    ...side(CONS_STR_FIELD_LEFT, LEFT),
    ...side(CONS_STR_FIELD_RIGHT, RIGHT),
    ...decoded(RIGHT),
    get(RIGHT),
    objectIs(flatType),
    ifEmpty<NeutralInstr>(
      [
        ...length(CUR),
        ...length(LEFT),
        { op: "i32.sub" },
        set(LEN),
        get(END),
        get(LEN),
        { op: "i32.sub" },
        set(END),
        ...copyUnits(RIGHT),
        get(LEFT),
        set(CUR),
      ],
      [...waitForLeft, get(RIGHT), set(CUR)],
    ),
    { op: "br", depth: 1 },
  ];
  return {
    locals: [
      ...["cur", "left", "right"].map((name) => ({ name, type: { kind: "ref" as const, typeIdx: anyStrTypeIdx } })),
      ...["end", "len"].map(i32Local),
      { name: "flat", type: nullableRef(flatType) },
      { name: "source", type: { kind: "ref" as const, typeIdx: dataType } },
      ...["from", "cursor"].map(i32Local),
      { name: "waiting", type: nullableRef(worklistTypeIndex) },
      i32Local("waitingCount"),
      { name: "grown", type: nullableRef(worklistTypeIndex) },
    ],
    body: [
      get(NODE),
      set(CUR),
      get(POS),
      ...length(NODE),
      { op: "i32.add" },
      set(END),
      ...whileLoopInstrs<NeutralInstr>([
        get(CUR),
        objectIs(consStrTypeIdx),
        ifEmpty<NeutralInstr>(rope),
        ...decoded(CUR),
        ...length(CUR),
        set(LEN),
        get(END),
        get(LEN),
        { op: "i32.sub" },
        set(END),
        ...copyUnits(CUR),
        get(WAITING_COUNT),
        { op: "i32.eqz" },
        { op: "br_if", depth: 1 },
        ...increment(WAITING_COUNT, -1),
        get(WAITING),
        get(WAITING_COUNT),
        { op: "sequence.get", type: worklistTypeIndex },
        { op: "object.non_null" },
        set(CUR),
      ]),
      get(POS),
      ...length(NODE),
      { op: "i32.add" },
    ],
  };
}
/** The flat string of param 0, a primitive string carried as `externref`: what a realm string adapter reads. */
export function flattenStringParam(anyStrTypeIdx: number, flatten: FuncHandle): NeutralInstr[] {
  return [
    { op: "local.get", index: 0 },
    { op: "value.to_object" },
    { op: "object.as", type: anyStrTypeIdx },
    { op: "call", funcIdx: flatten },
  ];
}
export interface StringFlattenResources {
  readonly copyTree: FuncHandle;
  readonly emptyLiteralGlobalIndex: number;
  readonly utf8Decoder: { readonly kind: "absent" } | { readonly kind: "present"; readonly handle: FuncHandle };
}

/** Preserve flat identity, including hashed strings and slices with a nonzero offset. */
function flattenEntryBody(layout: NativeStringLayout, nonFlat: NeutralInstr[]): NeutralInstr[] {
  const typeIdx = layout.nativeStrTypeIdx;
  return [
    { op: "local.get", index: 0 },
    { op: "object.is", type: typeIdx },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "ref", typeIdx } },
      then: [
        { op: "local.get", index: 0 },
        { op: "object.as", type: typeIdx },
      ],
      else: nonFlat,
    },
  ];
}

export function buildStringFlattenEntryDefinition(layout: NativeStringLayout, nonFlat: FuncHandle): NeutralFunction {
  return {
    locals: [],
    body: flattenEntryBody(layout, [
      { op: "local.get", index: 0 },
      { op: "call", funcIdx: nonFlat },
    ]),
  };
}

export function buildStringFlattenNonFlatDefinition(
  layout: NativeStringLayout,
  resources: StringFlattenResources,
): NeutralFunction {
  const { nativeStrTypeIdx: strTypeIdx, nativeStrDataTypeIdx: strDataTypeIdx, anyStrTypeIdx } = layout;
  const cons = flattenConsBody(
    layout,
    strDataTypeIdx,
    strTypeIdx,
    anyStrTypeIdx,
    resources.copyTree,
    resources.emptyLiteralGlobalIndex,
  );
  const decoder = resources.utf8Decoder;
  const body: NeutralInstr[] =
    layout.utf8StrTypeIdx >= 0 && decoder.kind === "present"
      ? [
          { op: "local.get", index: 0 },
          { op: "object.is", type: layout.utf8StrTypeIdx },
          {
            op: "if",
            blockType: { kind: "val", type: { kind: "ref", typeIdx: strTypeIdx } },
            then: [
              { op: "local.get", index: 0 },
              { op: "object.as", type: layout.utf8StrTypeIdx },
              { op: "call", funcIdx: decoder.handle },
            ],
            else: cons,
          },
        ]
      : cons;
  return {
    locals: [
      { name: "len", type: { kind: "i32" } },
      { name: "buf", type: { kind: "ref", typeIdx: strDataTypeIdx } },
      { name: "flat", type: { kind: "ref_null", typeIdx: strTypeIdx } },
    ],
    body,
  };
}

/** The direct backend uses the original single-function definition. */
export function buildStringFlattenDefinition(
  layout: NativeStringLayout,
  resources: StringFlattenResources,
): NeutralFunction {
  const nonFlat = buildStringFlattenNonFlatDefinition(layout, resources);
  return { locals: nonFlat.locals, body: flattenEntryBody(layout, nonFlat.body) };
}
