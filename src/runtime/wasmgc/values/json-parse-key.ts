// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9239) The property names of a JSON text. Most texts repeat a few names, so one parse keeps the strings it made, each
 * in the place its hash gives, and a name it finds again costs no new string and no second hash.
 *
 * (#9623) A parse starts with the program's own literals in these places. An object's key is then the very string by
 * which the program reads it, so the read compares two references instead of two texts and uses the key's place in the table.
 */
import { NAME_HASH, nativeStringLiteralHash } from "../../../shared/contracts/ordinary-record-layout.js";
import type { FuncHandle, LocalDef, TypeHandle } from "../../../wasm/model/instructions.js";
import type { TypeDef } from "../../../wasm/model/module-records.js";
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
import { JSON_CURSOR_FIELD } from "./json-parse-bodies.js";
import {
  HASHED_STRING_HASH_FIELD,
  NATIVE_STR_FIELD_DATA,
  NATIVE_STR_FIELD_LEN,
  type NativeStringLayout,
} from "./string-layouts.js";

/** A power of two. */
const KEPT_NAMES = 64;
const QUOTE = 34;
const BACKSLASH = 92;

/** Hashed strings all, but the type of a literal's global says only that it is a flat one. */
export const createJsonNamesType = (nativeStrTypeIdx: TypeHandle): TypeDef => ({
  kind: "array",
  name: "$JsonNames",
  element: nullableRef(nativeStrTypeIdx),
  mutable: true,
});

/** The global whose names a parse starts with; `literals` are the program's texts with their global, the first ones first. */
export function programNames(
  strings: Pick<NativeStringLayout, "nativeStrTypeIdx">,
  names: TypeHandle,
  literals: Iterable<readonly [text: string, global: number]>,
): NeutralInstr[] {
  const places = new Map<number, number>();
  for (const [text, global] of literals) {
    const place = nativeStringLiteralHash(text) & (KEPT_NAMES - 1);
    if (!places.has(place)) places.set(place, global);
  }
  return [
    ...Array.from({ length: KEPT_NAMES }, (_, place): NeutralInstr => {
      const global = places.get(place);
      return global === undefined
        ? { op: "object.null", type: strings.nativeStrTypeIdx }
        : { op: "global.get", index: global };
    }),
    { op: "sequence.new_fixed", type: names, length: KEPT_NAMES },
  ];
}

/** `(cursor) -> string`: the name at the cursor, which goes behind it. `string` reads a name with an escape or an error. */
export function buildJsonParseKey(d: {
  readonly cursor: TypeHandle;
  readonly namesField: number;
  readonly names: TypeHandle;
  readonly programNames: number;
  readonly strings: Pick<NativeStringLayout, "hashedStrTypeIdx" | "nativeStrDataTypeIdx">;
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
    index: i32Local("index"),
    names: { name: "names", type: nullableRef(d.names) },
    known: { name: "known", type: nullableRef(hashed) },
    text: { name: "text", type: nullableRef(units) },
  });
  const cursorField = (field: number): NeutralInstr[] => [get(at.cursor), recordGet(d.cursor, field)];
  const unitAt = (data: number, index: readonly NeutralInstr[]): NeutralInstr[] => [
    get(data),
    ...index,
    { op: "sequence.get_unsigned", type: units },
  ];
  const place: NeutralInstr[] = [get(at.names), get(at.hash), n(KEPT_NAMES - 1), { op: "i32.and" }];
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
  const inText: NeutralInstr[] = [get(at.start), get(at.index), { op: "i32.add" }];
  const whileInside = (depth: number): NeutralInstr[] => [
    get(at.index),
    get(at.length),
    { op: "i32.ge_u" },
    { op: "br_if", depth },
  ];
  const kept: NeutralInstr = {
    op: "block",
    blockType: { kind: "empty" },
    body: [
      ...place,
      { op: "sequence.get", type: d.names },
      { op: "object.as", type: hashed, nullable: true },
      tee(at.known),
      { op: "object.is_null" },
      { op: "br_if", depth: 0 },
      get(at.known),
      recordGet(hashed, HASHED_STRING_HASH_FIELD),
      get(at.hash),
      { op: "i32.ne" },
      get(at.known),
      recordGet(hashed, NATIVE_STR_FIELD_LEN),
      get(at.length),
      { op: "i32.ne" },
      { op: "i32.or" },
      { op: "br_if", depth: 0 },
      get(at.known),
      recordGet(hashed, NATIVE_STR_FIELD_DATA),
      set(at.text),
      blockLoop<NeutralInstr>([
        ...whileInside(1),
        ...unitAt(at.text, [get(at.index)]),
        ...unitAt(at.data, inText),
        { op: "i32.ne" },
        { op: "br_if", depth: 2 },
        ...increment(at.index),
        { op: "br", depth: 0 },
      ]),
      ...answer([get(at.known), { op: "object.non_null" }]),
    ],
  };
  const made: NeutralInstr[] = [
    get(at.length),
    { op: "sequence.new_default", type: units },
    tee(at.text),
    n(0),
    get(at.data),
    get(at.start),
    get(at.length),
    { op: "sequence.copy", to: units, from: units },
    ...place,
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
    tee(at.known),
    { op: "sequence.set", type: d.names },
    ...answer([get(at.known), { op: "object.non_null" }]),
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
        body: [
          ...scan,
          ...cursorField(d.namesField),
          tee(at.names),
          { op: "object.is_null" },
          ifEmpty<NeutralInstr>([
            get(at.cursor),
            n(KEPT_NAMES),
            { op: "sequence.new_default", type: d.names },
            tee(at.names),
            recordSet(d.cursor, d.namesField),
            get(at.names),
            n(0),
            { op: "global.get", index: d.programNames },
            n(0),
            n(KEPT_NAMES),
            { op: "sequence.copy", to: d.names, from: d.names },
          ]),
          kept,
          ...made,
        ],
      },
      get(0),
      { op: "call", funcIdx: d.string },
    ],
  };
}
