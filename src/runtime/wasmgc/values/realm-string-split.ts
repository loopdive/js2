// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle, LocalDef, TypeHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { RE_FLAG_U, RE_FLAG_V } from "../../contracts/regexp-bytecode.js";
import { type DenseArrayTypes, gatherFreshArray, nullable } from "./dense-array-bodies.js";
import { RE_FIELD_FLAGS, RE_FIELD_NGROUPS, RE_FIELD_NSCRATCH } from "./regexp-carrier-layouts.js";
import { advanceStringIndexInstrs, regExpSearchCall } from "./regexp-shared-instrs.js";
import {
  i32Const as i32,
  i32If,
  i32Local,
  ifEmpty,
  increment,
  localGet as get,
  localSet as put,
  localSlotTable,
} from "./emit-idioms.js";
import type { RegExpMatchLocals } from "./regexp-legacy-bodies.js";
import { search } from "./sequence-scans.js";
import { type SplitMemo, splitMemo } from "./string-split-memo.js";
import { flatStringStart, NATIVE_STR_FIELD_LEN, type NativeStringLayout } from "./string-layouts.js";

interface SplitOperands {
  readonly strings: NativeStringLayout;
  readonly flatten: FuncHandle;
  readonly createArray: FuncHandle;
  readonly arrays: DenseArrayTypes;
}

export interface RegExpSplitOperands {
  readonly object: TypeHandle;
  readonly matcherField: number;
  readonly matcher: TypeHandle;
  readonly array: TypeHandle;
  readonly search: FuncHandle;
  readonly undefinedValue: NeutralInstr[];
  /** (#9545) Records the match of the matcher and in the subject of these locals, which a search from `start` on finds. */
  readonly record?: (match: RegExpMatchLocals) => readonly NeutralInstr[];
}

/** A string separator needs nothing but the string itself. */
type Separator = "string" | RegExpSplitOperands;

const f64 = (value: number): PlainInstr => ({ op: "f64.const", value });
const call = (funcIdx: FuncHandle): PlainInstr => ({ op: "call", funcIdx });
const empty = { kind: "empty" } as const;

const SUBJECT = 3,
  SEPARATOR = 4,
  ARRAY = 5,
  LIMIT = 6,
  COUNT = 7,
  SIZE = 8,
  PREVIOUS = 9,
  CURSOR = 10,
  START = 11,
  END = 12,
  ELEMENTS = 13,
  LARGER = 14,
  FIRST_OWN = 15;
const I32 = { kind: "i32" } as const;

type Span = (start: number, end: number) => NeutralInstr[];
type Append = (value: NeutralInstr[]) => NeutralInstr[];
type Flatten = (param: number, slot: number) => NeutralInstr[];

interface SplitMatcher {
  readonly locals: LocalDef[];
  readonly prepare: NeutralInstr[];
  readonly memo?: SplitMemo;
  readonly find: NeutralInstr[];
  readonly advance: NeutralInstr[];
  readonly captures: NeutralInstr[];
}

/** String.prototype.split on native string storage, after the observable conversions in the IR caller. */
export function buildStringSplitDefinition(
  d: SplitOperands,
  separator: Separator,
): { locals: LocalDef[]; body: NeutralInstr[] } {
  const { anyStrTypeIdx, nativeStrTypeIdx: flat } = d.strings;
  const field = (local: number, fieldIdx: number): NeutralInstr[] => [
    get(local),
    { op: "record.get", type: flat, field: fieldIdx },
  ];
  const flatten = (param: number, slot: number): NeutralInstr[] => [
    get(param),
    { op: "value.to_object" },
    { op: "object.as", type: anyStrTypeIdx },
    call(d.flatten),
    put(slot),
  ];
  const range = (start: number, end: number): NeutralInstr[] => [
    get(end),
    get(start),
    { op: "i32.sub" },
    ...field(SUBJECT, 1),
    get(start),
    { op: "i32.add" },
    ...field(SUBJECT, 2),
    { op: "record.new", type: flat },
    { op: "value.from_object" },
  ];
  const pieces = gatherFreshArray(d.arrays, { array: ARRAY, count: COUNT, elements: ELEMENTS, larger: LARGER });
  const append: Append = pieces.push;
  const done: NeutralInstr[] = [...pieces.finish, get(ARRAY), { op: "return" }];
  const atLimit: NeutralInstr = {
    op: "if",
    blockType: empty,
    then: done,
  };
  const limitReached: NeutralInstr[] = [get(COUNT), get(LIMIT), { op: "i32.eq" }, atLimit];
  const matcher =
    separator === "string"
      ? stringMatcher(d, flatten, done)
      : regExpMatcher(d.strings, separator, range, (value) => [...append(value), ...limitReached]);
  const loop: NeutralInstr[] = [
    get(CURSOR),
    get(SIZE),
    { op: "i32.ge_u" },
    { op: "br_if", depth: 1 },
    ...matcher.find,
    get(START),
    get(SIZE),
    { op: "i32.ge_u" },
    { op: "br_if", depth: 1 },
    get(END),
    get(PREVIOUS),
    { op: "i32.le_s" },
    {
      op: "if",
      blockType: empty,
      then: matcher.advance,
      else: [
        ...append(range(PREVIOUS, START)),
        ...limitReached,
        ...matcher.captures,
        get(END),
        put(PREVIOUS),
        get(END),
        put(CURSOR),
      ],
    },
    { op: "br", depth: 0 },
  ];
  const ref = { kind: "ref", typeIdx: flat } as const;
  return {
    locals: [
      { name: "subject", type: ref },
      { name: "separator", type: separator === "string" ? ref : { kind: "ref", typeIdx: separator.matcher } },
      { name: "array", type: { kind: "externref" } },
      ...["limit", "count", "size", "previous", "cursor", "start", "end"].map(i32Local),
      ...["elements", "larger"].map((name): LocalDef => ({ name, type: nullable(d.arrays.elementsTypeIdx) })),
      ...matcher.locals,
    ],
    body: [
      ...toUint32(2),
      put(LIMIT),
      f64(0),
      call(d.createArray),
      put(ARRAY),
      get(LIMIT),
      { op: "i32.eqz" },
      { op: "if", blockType: empty, then: [get(ARRAY), { op: "return" }] },
      ...pieces.start,
      get(1),
      { op: "object.is_null" },
      {
        op: "if",
        blockType: empty,
        then: [...append([get(0)]), ...done],
      },
      ...flatten(0, SUBJECT),
      ...matcher.prepare,
      ...field(SUBJECT, 0),
      put(SIZE),
      get(SIZE),
      { op: "i32.eqz" },
      {
        op: "if",
        blockType: empty,
        then: [
          ...matcher.find,
          get(START),
          { op: "i32.eqz" },
          get(END),
          { op: "i32.eqz" },
          { op: "i32.and" },
          { op: "if", blockType: empty, then: done },
        ],
      },
      ...(matcher.memo?.recall ?? []),
      { op: "block", blockType: empty, body: [{ op: "loop", blockType: empty, body: loop }] },
      ...append(range(PREVIOUS, SIZE)),
      ...(matcher.memo?.remember ?? []),
      ...pieces.finish,
      get(ARRAY),
    ],
  };
}

/** The search stands in the loop itself: a call for each piece would prepare both strings again. */
function stringMatcher(
  { strings, arrays }: SplitOperands,
  flatten: Flatten,
  done: readonly NeutralInstr[],
): SplitMatcher {
  const { nativeStrTypeIdx: flat, nativeStrDataTypeIdx: dataType } = strings;
  const data = { kind: "ref", typeIdx: dataType } as const;
  const { at, locals } = localSlotTable(FIRST_OWN, {
    a: { name: "subject-data", type: data },
    aStart: i32Local("subject-start"),
    b: { name: "separator-data", type: data },
    bStart: i32Local("separator-start"),
    length: i32Local("separator-length"),
    last: i32Local("last"),
    first: i32Local("first"),
    at: i32Local("at"),
  });
  const { length } = at;
  const memo = splitMemo(
    strings,
    arrays,
    { subject: SUBJECT, separator: SEPARATOR, limit: LIMIT, count: COUNT, elements: ELEMENTS },
    FIRST_OWN + locals.length,
    done,
  );
  return {
    locals: [...locals, ...memo.locals],
    prepare: [
      ...flatten(1, SEPARATOR),
      get(SEPARATOR),
      { op: "record.get", type: flat, field: NATIVE_STR_FIELD_LEN },
      put(length),
    ],
    memo,
    find: [
      get(length),
      i32If(
        [
          ...flatStringStart(SUBJECT, flat),
          ...flatStringStart(SEPARATOR, flat),
          get(length),
          get(CURSOR),
          get(SIZE),
          get(length),
          { op: "i32.sub" },
          search(dataType, { ...at, place: START }),
        ],
        [get(CURSOR)], // The empty string is everywhere.
      ),
      put(START),
      get(START),
      get(length),
      { op: "i32.add" },
      put(END),
    ],
    advance: [get(START), i32(1), { op: "i32.add" }, put(CURSOR)],
    captures: [],
  };
}

function regExpMatcher(strings: NativeStringLayout, d: RegExpSplitOperands, range: Span, append: Append): SplitMatcher {
  const { at: own, locals } = localSlotTable(FIRST_OWN, {
    slots: i32Local("matcher-slots"),
    offsets: { name: "match-offsets", type: { kind: "ref", typeIdx: d.array } },
    unicode: i32Local("unicode"),
    groups: i32Local("group-count"),
    group: i32Local("group"),
    lo: i32Local("capture-start"),
    hi: i32Local("capture-end"),
  });
  const { slots, offsets, unicode } = own;
  const matcher = (fieldIdx: number): NeutralInstr[] => [
    get(SEPARATOR),
    { op: "record.get", type: d.matcher, field: fieldIdx },
  ];
  const searched = {
    regexp: SEPARATOR,
    subject: SUBJECT,
    carrier: d.matcher,
    flatString: strings.nativeStrTypeIdx,
    search: d.search,
  };
  // A match at the end of the subject splits nothing: §22.2.6.14 never tries that position, but in an empty subject.
  const recorded: NeutralInstr[] = d.record
    ? [
        get(START),
        get(SIZE),
        i32(1),
        { op: "i32.sub" },
        { op: "i32.le_u" },
        ifEmpty([...d.record({ matcher: SEPARATOR, subject: SUBJECT, start: [get(START)] })]),
      ]
    : [];
  const at = (index: NeutralInstr[]): NeutralInstr[] => [get(offsets), ...index, { op: "sequence.get", type: d.array }];
  return {
    locals,
    prepare: [
      get(1),
      { op: "value.to_object" },
      { op: "object.as", type: d.object },
      { op: "record.get", type: d.object, field: d.matcherField },
      put(SEPARATOR),
      ...matcher(RE_FIELD_FLAGS),
      i32(RE_FLAG_U | RE_FLAG_V),
      { op: "i32.and" },
      put(unicode),
      ...matcher(RE_FIELD_NGROUPS),
      put(own.groups),
      get(own.groups),
      i32(2),
      { op: "i32.mul" },
      ...matcher(RE_FIELD_NSCRATCH),
      { op: "i32.add" },
      put(slots),
      get(slots),
      { op: "sequence.new_default", type: d.array },
      put(offsets),
    ],
    // The first match from the cursor on is what trying one position after the other finds. Only a Unicode pattern
    // tries them here, because its positions are code points.
    find: [
      ...regExpSearchCall(searched, slots, [get(CURSOR)], [get(unicode)], [get(offsets)]),
      {
        op: "if",
        blockType: empty,
        then: [...at([i32(0)]), put(START), ...at([i32(1)]), put(END), ...recorded],
        else: [get(CURSOR), get(SIZE), get(unicode), { op: "select" }, put(START), i32(-1), put(END)],
      },
    ],
    advance: [
      ...advanceStringIndexInstrs(
        { nativeStr: strings.nativeStrTypeIdx, dataTypeIdx: strings.nativeStrDataTypeIdx },
        SUBJECT,
        START,
        unicode,
      ),
      put(CURSOR),
    ],
    captures: appendCaptures(d, own, range, append, at),
  };
}

function appendCaptures(
  d: RegExpSplitOperands,
  { groups, group, lo, hi }: { groups: number; group: number; lo: number; hi: number },
  range: Span,
  append: Append,
  at: (index: NeutralInstr[]) => NeutralInstr[],
): NeutralInstr[] {
  return [
    i32(1),
    put(group),
    {
      op: "block",
      blockType: empty,
      body: [
        {
          op: "loop",
          blockType: empty,
          body: [
            get(group),
            get(groups),
            { op: "i32.ge_u" },
            { op: "br_if", depth: 1 },
            ...at([get(group), i32(1), { op: "i32.shl" }]),
            put(lo),
            ...at([get(group), i32(1), { op: "i32.shl" }, i32(1), { op: "i32.add" }]),
            put(hi),
            ...append([
              get(lo),
              i32(0),
              { op: "i32.lt_s" },
              {
                op: "if",
                blockType: { kind: "val", type: { kind: "externref" } },
                then: d.undefinedValue,
                else: range(lo, hi),
              },
            ]),
            ...increment(group),
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
  ];
}

/** Reduce modulo 2^32 before converting; NaN and the remainder of Infinity saturate to zero. */
function toUint32(local: number): NeutralInstr[] {
  return [
    get(local),
    get(local),
    f64(2 ** 32),
    { op: "f64.div" },
    { op: "f64.trunc" },
    f64(2 ** 32),
    { op: "f64.mul" },
    { op: "f64.sub" },
    { op: "i64.trunc_sat_f64_s" },
    { op: "i32.wrap_i64" },
  ];
}
