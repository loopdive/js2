// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The parse records of the realm's JSON parser, kept for the walk with a reviver (`dynamic-json-parse.ts`). While it
 * captures, every value the parser answers is a record, and a container is one from its allocation on.
 */
import type { LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { StructTypeDef } from "../../../wasm/model/module-records.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { JSON_RECORD } from "../../../shared/contracts/json-parse-record.js";
import type { BuiltinFunctionPrototypeOperands as Runtime } from "./builtin-function-prototype-bodies.js";
import { CREATE_DATA_PROPERTY } from "./source-object-bodies.js";

const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const iff = (then: NeutralInstr[]): NeutralInstr => ({ op: "if", blockType: { kind: "empty" }, then });
const toAny: NeutralInstr = { op: "value.to_object" };
const toExtern: NeutralInstr = { op: "value.from_object" };
const absent: NeutralInstr = { op: "value.null" };
type Body = { locals: LocalDef[]; body: NeutralInstr[] };

const EXTERNREF: ValType = { kind: "externref" };

/** An immutable private record; only its dictionary of children is populated while parsing. */
export const createJsonRecordType = (): StructTypeDef => ({
  kind: "struct",
  name: "$JsonParseRecord",
  fields: Object.keys(JSON_RECORD).map((name) => ({ name, type: EXTERNREF, mutable: false })),
});

const field = (record: number, local: number, name: keyof typeof JSON_RECORD): NeutralInstr[] => [
  get(local),
  toAny,
  { op: "object.as", type: record },
  { op: "record.get", type: record, field: JSON_RECORD[name] },
];

/** `(capture) -> externref`: the container `create` pushes, or its record. */
export const createJsonContainer = (create: NeutralInstr[], record: number, k: Runtime): Body => ({
  locals: [{ name: "value", type: EXTERNREF }],
  body: [
    ...create,
    set(1),
    get(0),
    iff([
      get(1),
      { op: "call", funcIdx: k.createNull },
      absent,
      { op: "record.new", type: record },
      toExtern,
      { op: "return" },
    ]),
    get(1),
  ],
});

/**
 * Unwraps a captured parent and child into their values, with the child's record kept in the parent's. The key is
 * stable, including repeated object keys and "__proto__".
 */
export const unwrapJsonMember = (
  record: number,
  k: Runtime,
  parent: number,
  child: number,
  key: NeutralInstr[],
): NeutralInstr[] => [
  get(parent),
  toAny,
  { op: "object.is", type: record },
  iff([
    ...field(record, parent, "children"),
    ...key,
    get(child),
    { op: "f64.const", value: CREATE_DATA_PROPERTY },
    { op: "call", funcIdx: k.defineDataBody },
    { op: "drop" },
    ...field(record, parent, "value"),
    set(parent),
    ...field(record, child, "value"),
    set(child),
  ]),
];

/** `(value, data, start, end) -> anyref`: the record of a parsed value; a container is one already. */
export const buildJsonFinishRecordDefinition = (record: number, stringType: number): Body => ({
  locals: [],
  body: [
    get(0),
    { op: "object.is", type: record },
    iff([get(0), { op: "return" }]),
    get(0),
    toExtern,
    absent,
    get(3),
    get(2),
    { op: "i32.sub" },
    get(2),
    get(1),
    { op: "record.new", type: stringType },
    toExtern,
    { op: "record.new", type: record },
  ],
});

/** `js.object.json-record(record, field) -> externref`. */
export const buildJsonRecordFieldDefinition = (record: number): Body => {
  const answer = (name: keyof typeof JSON_RECORD): NeutralInstr[] => [
    get(1),
    { op: "i32.const", value: JSON_RECORD[name] },
    { op: "i32.eq" },
    iff([...field(record, 0, name), { op: "return" }]),
  ];
  return { locals: [], body: [...answer("value"), ...answer("children"), ...field(record, 0, "source")] };
};
