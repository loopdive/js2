// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9545) %RegExp%'s legacy statics over the last match. A match records only its matcher, its subject and where its
 * search began ({@link recordRegExpMatch}), so that it costs next to nothing; a getter runs that search again for the
 * captures ({@link buildRegExpLegacyPart}).
 */
import type { RegExpLegacySlots } from "../../contracts/realm-regexp-legacy.js";
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralFunction, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  globalGet,
  globalSet,
  i32Const as int,
  i32If,
  i32Local,
  ifEmpty as when,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  objectAs,
  objectIs,
} from "./emit-idioms.js";
import { RE_FIELD_NGROUPS } from "./regexp-carrier-layouts.js";
import { regExpSearchCall, regExpSlotCount, type RegExpSearchOperands } from "./regexp-shared-instrs.js";
import {
  NATIVE_STR_FIELD_DATA,
  NATIVE_STR_FIELD_LEN,
  NATIVE_STR_FIELD_OFF,
  flatStringField,
} from "./string-layouts.js";

/** The globals of the last match; all are null before the first one. */
export interface RegExpLastMatch {
  readonly matcher: number;
  readonly subject: number;
  /** The search from here on finds the match. */
  readonly start: number;
  /** What the program stored in `RegExp.input` since the match, else null. */
  readonly input: number;
}

const EXT = { kind: "externref" } as const;

/** A match by the locals of its matcher and its subject, which a search from `start` on finds. */
export interface RegExpMatchLocals {
  readonly matcher: number;
  readonly subject: number;
  readonly start: readonly NeutralInstr[];
}

/** Makes `match` the last one. */
export const recordRegExpMatch = (
  last: RegExpLastMatch,
  anyString: number,
  match: RegExpMatchLocals,
): NeutralInstr[] => [
  get(match.matcher),
  globalSet(last.matcher),
  get(match.subject),
  globalSet(last.subject),
  ...match.start,
  globalSet(last.start),
  { op: "object.null", type: anyString },
  globalSet(last.input),
];

export interface RegExpLegacyPartOperands extends Omit<RegExpSearchOperands, "regexp" | "subject"> {
  readonly last: RegExpLastMatch;
  readonly words: number;
  readonly empty: readonly NeutralInstr[];
}

/** The argument of {@link buildRegExpLegacyPart} that stands for no slot: the subject's beginning or its end. */
const SUBJECT_EDGE = -1;
/** The part between fixed slots, through the function `part`. */
export const legacySlots = (
  { from = SUBJECT_EDGE, to = SUBJECT_EDGE }: RegExpLegacySlots,
  part: FuncHandle,
): NeutralInstr[] => [int(from), int(to), { op: "call", funcIdx: part }];

/**
 * `(from, to) -> string`: the subject of the last match between two capture slots; the empty string without a match, for
 * a group the pattern does not have and for one that took no part.
 */
export function buildRegExpLegacyPart(d: RegExpLegacyPartOperands): NeutralFunction {
  const [from, to] = [0, 1];
  const { at, locals } = localSlotTable(2, {
    regexp: { name: "matcher", type: { kind: "ref_null", typeIdx: d.carrier } },
    subject: { name: "subject", type: { kind: "ref_null", typeIdx: d.flatString } },
    captures: { name: "captures", type: { kind: "ref_null", typeIdx: d.words } },
    slots: i32Local("slots"),
    begin: i32Local("begin"),
  });
  const { regexp, subject, captures, slots, begin } = at;
  const none: NeutralInstr = when([...d.empty, { op: "return" }]);
  const capture = (slot: NeutralInstr): NeutralInstr[] => [
    get(captures),
    { op: "object.non_null" },
    slot,
    { op: "sequence.get", type: d.words },
  ];
  const position = (slot: number, edge: NeutralInstr[]): NeutralInstr[] => [
    get(slot),
    int(SUBJECT_EDGE),
    { op: "i32.eq" },
    i32If(edge, capture(get(slot))),
  ];
  const text = (field: number) => flatStringField(subject, d.flatString, field);
  return {
    locals,
    body: [
      globalGet(d.last.matcher),
      tee(regexp),
      { op: "object.is_null" },
      none,
      get(from),
      ...groupSlots(get(regexp), d.carrier),
      { op: "i32.ge_s" },
      none,
      globalGet(d.last.subject),
      set(subject),
      ...regExpSlotCount(regexp, d.carrier),
      set(slots),
      int(-1),
      get(slots),
      { op: "sequence.new", type: d.words },
      set(captures),
      ...regExpSearchCall(
        { ...d, regexp, subject },
        slots,
        [globalGet(d.last.start)],
        [int(0)],
        [get(captures), { op: "object.non_null" }],
      ),
      { op: "drop" },
      // The next getter finds the match at once.
      ...capture(int(0)),
      globalSet(d.last.start),
      ...position(from, [int(0)]),
      tee(begin),
      int(0),
      { op: "i32.lt_s" },
      none,
      ...position(to, text(NATIVE_STR_FIELD_LEN)),
      get(begin),
      { op: "i32.sub" },
      ...text(NATIVE_STR_FIELD_OFF),
      get(begin),
      { op: "i32.add" },
      ...text(NATIVE_STR_FIELD_DATA),
      { op: "record.new", type: d.flatString },
      { op: "value.from_object" },
    ],
  };
}

/** The number of capture slots the groups of the matcher on the stack have. */
const groupSlots = (matcher: NeutralInstr, carrier: number): NeutralInstr[] => [
  matcher,
  { op: "record.get", type: carrier, field: RE_FIELD_NGROUPS },
  int(2),
  { op: "i32.mul" },
];

/** The last group of the last match, through the function `part`; the empty string for a pattern without groups. */
export const lastParenPart = (
  d: Pick<RegExpLegacyPartOperands, "last" | "carrier" | "empty">,
  part: FuncHandle,
): NeutralInstr[] => {
  const slot = (offset: number): NeutralInstr[] => [
    ...groupSlots(globalGet(d.last.matcher), d.carrier),
    int(offset),
    { op: "i32.add" },
  ];
  const noGroup: NeutralInstr[] = [...slot(-2), { op: "i32.eqz" }];
  return [
    globalGet(d.last.matcher),
    { op: "object.is_null" },
    i32If([int(1)], noGroup),
    {
      op: "if",
      blockType: { kind: "val", type: EXT },
      then: [...d.empty],
      else: [...slot(-2), ...slot(-1), { op: "call", funcIdx: part }],
    },
  ];
};

/** The string in `global`, or what `otherwise` leaves where that is null. */
export const storedInput = (global: number, otherwise: readonly NeutralInstr[]): NeutralInstr[] => [
  globalGet(global),
  { op: "object.is_null" },
  {
    op: "if",
    blockType: { kind: "val", type: EXT },
    then: [...otherwise],
    else: [globalGet(global), { op: "value.from_object" }],
  },
];

/** Stores parameter 1 as `RegExp.input`; ToString of a value that is no string is the program's, so one aborts. */
export const setLegacyInput = (input: number, anyString: number): NeutralInstr[] => [
  get(1),
  { op: "value.to_object" },
  objectIs(anyString),
  { op: "i32.eqz" },
  when([{ op: "unreachable" }]),
  get(1),
  { op: "value.to_object" },
  objectAs(anyString),
  globalSet(input),
];
