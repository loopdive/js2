// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9239, #9623) How a parse reads a name, with the strings of `json-names.ts`. */
import { NAME_HASH } from "../../../shared/contracts/ordinary-record-layout.js";
import type { FuncHandle, LocalDef, TypeHandle } from "../../../wasm/model/instructions.js";
import { NO_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  blockLoop,
  equals,
  i32Const as n,
  i32Local,
  ifEmpty,
  increment,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  nullableRef,
  objectAs,
  recordGet,
  recordSet,
} from "./emit-idioms.js";
import { type JsonNames, KEPT_NAMES, type NameStrings } from "./json-names.js";
import { JSON_CURSOR_FIELD } from "./json-parse-cursor.js";

const QUOTE = 34;
const BACKSLASH = 92;
/** Longer names are rarely repeated, and would take much memory. */
const LONGEST_KEPT = 64;
/**
 * Keeping a name costs more than making it, so a text whose names never come again must not replace the kept ones. The
 * credit begins with `full`. A kept name found again earns one up to `full`, and keeping one costs `price`. Below zero
 * each name that is not kept costs one, until the credit falls under `lowest` and is `full` again. The program's literals
 * are kept without a price: they do come again.
 */
export const NAME_CREDIT = { full: 512, price: 8, lowest: -256 } as const;

/** `(cursor) -> string`: the name at the cursor, which goes behind it. `string` reads a name with an escape or an error. */
export function buildJsonParseKey(d: {
  readonly cursor: TypeHandle;
  readonly hashesType: TypeHandle;
  /** Begins with {@link noKeptNames}. */
  readonly kept: JsonNames;
  /** {@link programNames}. */
  readonly spelled: JsonNames;
  /** The global that begins with {@link NAME_CREDIT}. */
  readonly credit: number;
  readonly strings: NameStrings;
  /** {@link buildJsonNameTest}. */
  readonly isName: FuncHandle;
  readonly string: FuncHandle;
}): { locals: LocalDef[]; body: NeutralInstr[] } {
  const { hashedStrTypeIdx: hashed, nativeStrDataTypeIdx: units } = d.strings;
  const { at, locals } = localSlotTable(1, {
    cursor: { name: "cursor", type: nullableRef(d.cursor) },
    data: { name: "data", type: nullableRef(units) },
    end: i32Local("end"),
    position: i32Local("position"),
    start: i32Local("start"),
    unit: i32Local("unit"),
    hash: i32Local("hash"),
    length: i32Local("length"),
    place: i32Local("place"),
    known: { name: "known", type: nullableRef(hashed) },
    text: { name: "text", type: nullableRef(units) },
  });
  const cursorField = (field: number): NeutralInstr[] => [get(at.cursor), recordGet(d.cursor, field)];
  const unitAt = (data: number, index: readonly NeutralInstr[]): NeutralInstr[] => [
    get(data),
    ...index,
    { op: "sequence.get_unsigned", type: units },
  ];
  /** Leaves the block `depth` blocks out unless a code unit is left, which goes to `unit`. */
  const next = (depth: number): NeutralInstr[] => [
    get(at.position),
    get(at.end),
    { op: "i32.ge_s" },
    { op: "br_if", depth },
    ...unitAt(at.data, [get(at.position)]),
    set(at.unit),
  ];
  const answer = (name: readonly NeutralInstr[]): NeutralInstr[] => [
    get(at.cursor),
    get(at.position),
    n(1),
    { op: "i32.add" },
    recordSet(d.cursor, JSON_CURSOR_FIELD.position),
    ...name,
    { op: "return" },
  ];
  const scan: NeutralInstr[] = [
    ...next(0),
    get(at.unit),
    n(QUOTE),
    { op: "i32.ne" },
    { op: "br_if", depth: 0 },
    ...increment(at.position),
    get(at.position),
    set(at.start),
    n(NAME_HASH.offset),
    set(at.hash),
    blockLoop<NeutralInstr>([
      ...next(2),
      ...equals(at.unit, QUOTE),
      { op: "br_if", depth: 1 },
      get(at.unit),
      n(0x20),
      { op: "i32.lt_u" },
      ...equals(at.unit, BACKSLASH),
      { op: "i32.or" },
      { op: "br_if", depth: 2 },
      get(at.hash),
      get(at.unit),
      { op: "i32.xor" },
      n(NAME_HASH.prime),
      { op: "i32.mul" },
      set(at.hash),
      ...increment(at.position),
      { op: "br", depth: 0 },
    ]),
    get(at.position),
    get(at.start),
    { op: "i32.sub" },
    set(at.length),
    get(at.hash),
    n(NAME_HASH.computed),
    { op: "i32.or" },
    set(at.hash),
  ];
  /** The two places of a hash among the kept names. */
  const first: NeutralInstr[] = [get(at.hash), n(KEPT_NAMES - 1), { op: "i32.and" }];
  const second: NeutralInstr[] = [...first, n(1), { op: "i32.xor" }];
  const hashAt = ({ hashes }: JsonNames, place: readonly NeutralInstr[]): NeutralInstr[] => [
    { op: "global.get", index: hashes },
    ...place,
    { op: "sequence.get", type: d.hashesType },
  ];
  const nameAt = ({ type, global }: JsonNames, place: readonly NeutralInstr[]): NeutralInstr[] => [
    { op: "global.get", index: global },
    ...place,
    { op: "sequence.get", type },
  ];
  const keep = (
    place: readonly NeutralInstr[],
    name: readonly NeutralInstr[],
    hash: readonly NeutralInstr[],
  ): NeutralInstr[] => [
    ...[{ op: "global.get", index: d.kept.global } as const, ...place, ...name],
    { op: "sequence.set", type: d.kept.type },
    ...[{ op: "global.get", index: d.kept.hashes } as const, ...place, ...hash],
    { op: "sequence.set", type: d.hashesType },
  ];
  const remember: NeutralInstr[] = [
    ...keep(second, nameAt(d.kept, first), hashAt(d.kept, first)),
    ...keep(first, [get(at.known)], [get(at.hash)]),
  ];
  const knownName: NeutralInstr[] = [get(at.known), { op: "object.non_null" }];
  /** Answers the name of `names` at `place`, whose hash is the sought one, if it is the name. */
  const answerName = (names: JsonNames, place: readonly NeutralInstr[], before: readonly NeutralInstr[]) => [
    ...nameAt(names, place),
    { op: "object.as", type: hashed, nullable: true } as const,
    ...[tee(at.known), get(at.data), get(at.start), get(at.length), { op: "call", funcIdx: d.isName } as const],
    ifEmpty<NeutralInstr>([...before, ...answer(knownName)]),
  ];
  const credit: NeutralInstr = { op: "global.get", index: d.credit };
  const setCredit: NeutralInstr = { op: "global.set", index: d.credit };
  const earn: NeutralInstr[] = [
    ...[credit, credit, n(NAME_CREDIT.full), { op: "i32.lt_s" } as const, { op: "i32.add" } as const],
    setCredit,
  ];
  const spend = (amount: number): NeutralInstr[] => [credit, n(amount), { op: "i32.sub" }, setCredit];
  const pay: NeutralInstr[] = [
    ...[credit, n(0), { op: "i32.gt_s" } as const],
    ...[get(at.length), n(LONGEST_KEPT), { op: "i32.le_u" } as const, { op: "i32.and" } as const],
    ifEmpty<NeutralInstr>(
      [...spend(NAME_CREDIT.price), ...remember],
      [
        ...spend(1),
        ...[credit, n(NAME_CREDIT.lowest), { op: "i32.lt_s" } as const],
        ifEmpty<NeutralInstr>([n(NAME_CREDIT.full), setCredit]),
      ],
    ),
  ];
  const kept = [first, second].flatMap((place): NeutralInstr[] => [
    ...hashAt(d.kept, place),
    ...[get(at.hash), { op: "i32.eq" } as const],
    ifEmpty<NeutralInstr>(answerName(d.kept, place, earn)),
  ]);
  const spelled: NeutralInstr[] = [
    get(at.hash),
    set(at.place),
    blockLoop<NeutralInstr>([
      ...hashAt(d.spelled, [
        get(at.place),
        { op: "global.get", index: d.spelled.hashes },
        { op: "sequence.length" },
        n(1),
        { op: "i32.sub" },
        { op: "i32.and" },
        tee(at.place),
      ]),
      tee(at.unit),
      { op: "i32.eqz" },
      { op: "br_if", depth: 1 },
      ...[get(at.unit), get(at.hash), { op: "i32.eq" } as const],
      ifEmpty<NeutralInstr>(answerName(d.spelled, [get(at.place)], remember)),
      ...increment(at.place),
      { op: "br", depth: 0 },
    ]),
  ];
  const made: NeutralInstr[] = [
    get(at.length),
    { op: "sequence.new_default", type: units },
    tee(at.text),
    n(0),
    get(at.data),
    get(at.start),
    get(at.length),
    { op: "sequence.copy", to: units, from: units },
    get(at.length),
    n(0),
    get(at.text),
    { op: "object.non_null" },
    get(at.hash),
    n(0),
    { op: "object.null", type: NO_OBJECT },
    { op: "object.null", type: NO_OBJECT },
    { op: "object.null", type: NO_OBJECT },
    { op: "record.new", type: hashed },
    set(at.known),
    ...pay,
    ...answer(knownName),
  ];
  return {
    locals,
    body: [
      get(0),
      objectAs(d.cursor),
      set(at.cursor),
      ...cursorField(JSON_CURSOR_FIELD.data),
      set(at.data),
      ...cursorField(JSON_CURSOR_FIELD.position),
      set(at.position),
      ...cursorField(JSON_CURSOR_FIELD.end),
      set(at.end),
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [...scan, ...kept, ...spelled, ...made],
      },
      get(0),
      { op: "call", funcIdx: d.string },
    ],
  };
}
