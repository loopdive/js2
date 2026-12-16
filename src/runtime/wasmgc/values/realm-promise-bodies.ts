// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8071) The realm's promises (§27.2.6) and its job queue (§9.5), the bodies of `js.object.create-promise`,
 * `js.object.promise-*` and the two job contracts. A promise is an ordinary object with three private slots:
 * [[PromiseState]] (`PROMISE_STATE`), [[PromiseResult]] and its reactions, an argument vector the
 * IR reads. An [[AlreadyResolved]] record is an argument vector too: empty until its claim, which sets its length. The queue is one global
 * argument vector of jobs, taken whole by the drain, so a job a job enqueues runs in a later batch, in order.
 */
import type { FuncHandle, Instr } from "../../../wasm/model/instructions.js";
import type { StructTypeDef } from "../../../wasm/model/module-records.js";
import { PROMISE_STATE } from "../../../shared/contracts/promise-members.js";
import { OBJECT_FIELD } from "./object-layouts.js";
import { NATIVE_OBJECT_INITIAL_CAPACITY, ordinaryObjectStorageFields } from "./ordinary-object-storage-bodies.js";
import type { SourceObjectDefinition } from "./source-object-bodies.js";

const PROMISE_FIELD = Object.freeze({
  state: OBJECT_FIELD.nextSeq + 1,
  result: OBJECT_FIELD.nextSeq + 2,
  reactions: OBJECT_FIELD.nextSeq + 3,
} as const);
const VECTOR_LENGTH = 0;
const VECTOR_DATA = 1;

export interface PromiseOperands {
  readonly promiseTypeIdx: number;
  readonly objectTypeIdx: number;
  readonly mapTypeIdx: number;
  readonly vectorTypeIdx: number;
  readonly vectorArrayTypeIdx: number;
  /** The realm's `() -> vector` and `(vector, value)` append, both over externrefs. */
  readonly newVector: FuncHandle;
  readonly push: FuncHandle;
}

/** The carrier: the ordinary object's `fields` followed by the promise's slots. */
export const createPromiseCarrierType = (
  name: string,
  objectTypeIdx: number,
  fields: StructTypeDef["fields"],
): StructTypeDef => ({
  kind: "struct",
  name,
  final: true,
  superTypeIdx: objectTypeIdx,
  fields: [
    ...fields,
    { name: "[[PromiseState]]", type: { kind: "i32" }, mutable: true },
    { name: "[[PromiseResult]]", type: { kind: "externref" }, mutable: true },
    { name: "[[PromiseReactions]]", type: { kind: "externref" }, mutable: true },
  ],
});

const get = (index: number): Instr => ({ op: "local.get", index });
const promise = (d: PromiseOperands): Instr[] => [
  get(0),
  { op: "any.convert_extern" },
  { op: "ref.cast", typeIdx: d.promiseTypeIdx },
];
const slot = (d: PromiseOperands, field: number): Instr[] => [
  ...promise(d),
  { op: "struct.get", typeIdx: d.promiseTypeIdx, fieldIdx: field },
];
const store = (d: PromiseOperands, field: number, value: Instr[]): Instr[] => [
  ...promise(d),
  ...value,
  { op: "struct.set", typeIdx: d.promiseTypeIdx, fieldIdx: field },
];
const definition = (body: Instr[], locals: SourceObjectDefinition["locals"] = []): SourceObjectDefinition => ({
  locals,
  body,
});

/** `() -> promise`: a new pending promise whose [[Prototype]] `prototype` pushes (§27.2.3.1 steps 3-7). */
export function buildPromiseCreate(d: PromiseOperands, prototype: readonly Instr[]): SourceObjectDefinition {
  return definition([
    ...prototype,
    { op: "any.convert_extern" },
    { op: "ref.cast", typeIdx: d.objectTypeIdx },
    ...ordinaryObjectStorageFields(d.mapTypeIdx, NATIVE_OBJECT_INITIAL_CAPACITY),
    { op: "i32.const", value: PROMISE_STATE.pending },
    { op: "ref.null.extern" },
    { op: "call", funcIdx: d.newVector },
    { op: "struct.new", typeIdx: d.promiseTypeIdx },
    { op: "extern.convert_any" },
  ]);
}

/** `(value) -> state`: the [[PromiseState]] of a promise, `PROMISE_STATE.none` for any other value. */
export function buildPromiseState(d: PromiseOperands): SourceObjectDefinition {
  return definition([
    get(0),
    { op: "any.convert_extern" },
    { op: "ref.test", typeIdx: d.promiseTypeIdx },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "f64" } },
      then: [...slot(d, PROMISE_FIELD.state), { op: "f64.convert_i32_s" }],
      else: [{ op: "f64.const", value: PROMISE_STATE.none }],
    },
  ]);
}

/** `(promise) -> value`: its [[PromiseResult]]. */
export const buildPromiseResult = (d: PromiseOperands): SourceObjectDefinition =>
  definition(slot(d, PROMISE_FIELD.result));

/**
 * `(promise, state, value) -> reactions`: settles the pending promise (FulfillPromise / RejectPromise steps 2-6) and
 * answers the reactions it held, which it drops.
 */
export function buildPromiseSettle(d: PromiseOperands): SourceObjectDefinition {
  return definition([
    ...slot(d, PROMISE_FIELD.reactions),
    ...store(d, PROMISE_FIELD.state, [get(1), { op: "i32.trunc_sat_f64_s" }]),
    ...store(d, PROMISE_FIELD.result, [get(2)]),
    ...store(d, PROMISE_FIELD.reactions, [{ op: "call", funcIdx: d.newVector }]),
  ]);
}

/** `(promise, reaction)`: appends a reaction to the pending promise's list (PerformPromiseThen step 11). */
export const buildPromiseReact = (d: PromiseOperands): SourceObjectDefinition =>
  definition([...slot(d, PROMISE_FIELD.reactions), get(1), { op: "call", funcIdx: d.push }]);

const record = (d: PromiseOperands): Instr[] => [
  get(0),
  { op: "any.convert_extern" },
  { op: "ref.cast", typeIdx: d.vectorTypeIdx },
];

/** `(record) -> claimed`: whether the [[AlreadyResolved]] record was still empty; it is marked (length 1) either way. */
export function buildPromiseClaim(d: PromiseOperands): SourceObjectDefinition {
  const CLAIMED = 1;
  return definition(
    [
      ...record(d),
      { op: "struct.get", typeIdx: d.vectorTypeIdx, fieldIdx: VECTOR_LENGTH },
      { op: "i32.eqz" },
      { op: "local.set", index: CLAIMED },
      ...record(d),
      { op: "i32.const", value: 1 },
      { op: "struct.set", typeIdx: d.vectorTypeIdx, fieldIdx: VECTOR_LENGTH },
      get(CLAIMED),
    ],
    [{ name: "claimed", type: { kind: "i32" } }],
  );
}

/** (#8091) `(record, index, value)`: stores `value` as the element `index` (below its length) of a record. */
export const buildPromiseRecordSet = (d: PromiseOperands): SourceObjectDefinition =>
  definition([
    ...record(d),
    { op: "struct.get", typeIdx: d.vectorTypeIdx, fieldIdx: VECTOR_DATA },
    get(1),
    { op: "i32.trunc_sat_f64_s" },
    get(2),
    { op: "array.set", typeIdx: d.vectorArrayTypeIdx },
  ]);

/** `(job)`: appends a job to the queue in the global `queue`, which it makes where there is none. */
export function buildEnqueueJob(d: Pick<PromiseOperands, "newVector" | "push">, queue: number): SourceObjectDefinition {
  return definition([
    { op: "global.get", index: queue },
    { op: "ref.is_null" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "call", funcIdx: d.newVector },
        { op: "global.set", index: queue },
      ],
    },
    { op: "global.get", index: queue },
    get(0),
    { op: "call", funcIdx: d.push },
  ]);
}

/** `() -> jobs`: the queued jobs (null for none), leaving the queue empty. */
export const buildTakeJobs = (queue: number): SourceObjectDefinition =>
  definition([{ op: "global.get", index: queue }, { op: "ref.null.extern" }, { op: "global.set", index: queue }]);
