// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10772, #10799) JSON.stringify writes the members of a record from its shape and its values, on both kinds of records.
// The writer's own way reads the property table, and a record that gets one is an ordinary object from then on, also for
// the reads that follow.
import {
  block,
  eqz,
  i32Const as n,
  i32Local,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
  miss,
  objectIs,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { NOT_PLAIN, OPEN } from "../../../runtime/wasmgc/values/json-plain-bodies.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { RecordOperations } from "./receiver-layout-bodies.js";
import { guardLiveRecord, type LiveRecord } from "./record-table-reads.js";

type Fn = WasmFunction<NeutralInstr>;
export type JsonWriter = NonNullable<RecordOperations["jsonWriter"]>;

/** What {@link jsonRecord} answers for an object that it leaves to the writer's own way. */
const OTHER = -1;
const ret = { op: "return" } as const;
/** Gives the whole text up, for the general algorithm. */
export const notPlain = (): NeutralInstr[] => [n(NOT_PLAIN), ret];

const [OUT, OBJECT, DEPTH] = [0, 1, 2];
/** The locals of {@link jsonRecord}: the record, where the name of a member starts, and the unit before the next one. */
interface Locals {
  readonly owner: number;
  readonly start: number;
  readonly next: number;
}

/**
 * The body of `(output, object, depth) -> i32`, which writes the object if it is a record and answers as the writer of an
 * object, or {@link OTHER}. `prepare` leaves the block where the record is to go the writer's own way.
 */
export const jsonRecord = (
  d: LiveRecord,
  { plainPrototype, close }: JsonWriter,
  at: Locals,
  prepare: readonly NeutralInstr[],
  members: readonly NeutralInstr[],
): NeutralInstr[] => [
  block([
    ...guardLiveRecord(d, OBJECT, at.owner),
    get(OUT),
    get(at.owner),
    { op: "call", funcIdx: plainPrototype },
    eqz,
    miss,
    ...prepare,
    n(OPEN),
    set(at.next),
    ...members,
    get(OUT),
    get(at.next),
    { op: "call", funcIdx: close },
    ret,
  ]),
  n(OTHER),
];

/** One member, whose quoted name `name` pushes. */
export const jsonMember = (
  { memberName, memberValue }: JsonWriter,
  at: Locals,
  name: readonly NeutralInstr[],
  value: readonly NeutralInstr[],
): NeutralInstr[] => [
  get(OUT),
  ...name,
  get(at.next),
  { op: "call", funcIdx: memberName },
  set(at.start),
  get(OUT),
  ...value,
  get(DEPTH),
  get(at.start),
  get(at.next),
  { op: "call", funcIdx: memberValue },
  tee(at.next),
  eqz,
  ifEmpty<NeutralInstr>(notPlain()),
];

/**
 * The writer of an object (`json-plain-bodies.ts`) with the way for records in front. That is a function of its own: with
 * all of it in the writer, engines no longer inline what other objects need.
 */
export function writeRecords(fn: Fn, arity: number, d: LiveRecord, write: number): Fn {
  const answer = arity + fn.locals.length;
  const operands = Array.from({ length: arity }, (_, i) => get(i));
  return {
    ...fn,
    locals: [...fn.locals, i32Local("written")],
    body: [
      block([
        get(1),
        objectIs(d.record),
        eqz,
        miss,
        ...operands,
        { op: "call", funcIdx: write },
        tee(answer),
        n(OTHER),
        { op: "i32.eq" },
        miss,
        get(answer),
        ret,
      ]),
      ...fn.body,
    ],
  };
}
