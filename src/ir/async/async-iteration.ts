// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8401) The async iteration a coroutine's frame runs on the Prepared path: a `for await` ({@link iterateAsync}) and a
// `yield*` of an async generator ({@link delegateAsync}). The frame awaits between the protocol's calls
// (`program/dynamic-async-iterator-record.ts`).
//
// An iterable without `@@asyncIterator` iterates by its sync iterator behind %AsyncFromSyncIteratorPrototype% (§27.1.5).
// No program reaches that object, so the frame runs its steps itself and keeps their jobs: one for the promise of the
// result object, which a step that throws rejects, and before it one for the step's value.
import {
  IR_DYN_ASYNC_ITERATION,
  IR_DYN_ASYNC_ITERATOR_ANSWER,
  IR_DYN_ASYNC_ITERATOR_CALL,
  IR_DYN_ASYNC_ITERATOR_OPEN,
  IR_DYN_ITERATION_ARRAY_LIKE,
  IR_DYN_ITERATOR_LACKS_METHOD,
  IR_DYN_SYNC_ITERATOR_CALL,
} from "../../shared/contracts/dynamic-async-iteration-helper.js";
import { IR_DYN_ITERATOR_CLOSE_THROW } from "../../shared/contracts/dynamic-for-of-helper.js";
import { RESUME_MODE } from "../../shared/contracts/frame-auxiliaries.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { delegate, type DelegatedCall, type DynamicIteration } from "../dynamic/dynamic-iteration.js";
import { dynamicNamedPropertyRead } from "../dynamic/dynamic-member-keys.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";

/** Suspend the frame until `value` settles; the result is what it is resumed with. */
export type EmitAwait = (value: IrValueId) => IrValueId;

/** The {@link EmitAwait} of a frame that `cx` lowers: an async generator's marks its awaits apart from its yields. */
export const awaitIn =
  (cx: { readonly builder: IrFunctionBuilder; readonly asyncGenerator?: unknown }): EmitAwait =>
  (value) =>
    cx.builder.emitGenYield(value, cx.asyncGenerator ? { mark: "awaited" } : {});

const I32 = irVal({ kind: "i32" });

/** A call of the iterator's method: the resume mode that names it, and what a `yield*` passes on. */
type MethodCall = Pick<DelegatedCall, "mode"> & Partial<DelegatedCall>;

/** The steps of one async iteration, whose answer the frame keeps in slots over its awaits. */
export interface AsyncIteration {
  /** The opened value; of an array-like, its object. */
  readonly opened: IrValueId;
  /** Whether the opened value has no iterator (`IR_DYN_ASYNC_ITERATOR_OR_ARRAY_LIKE`): then no step may run. */
  readonly isArrayLike: () => IrValueId;
  /** Call the method and await its answer, which sets `done` and, unless that is the end, `value`. */
  readonly step: (call: MethodCall, readsLastValue: boolean) => void;
  /** AsyncIteratorClose (§7.4.15) of a normal completion. */
  readonly close: () => void;
  readonly done: () => IrValueId;
  readonly value: () => IrValueId;
}

const modeOf = (builder: IrFunctionBuilder, name: keyof typeof RESUME_MODE): IrValueId =>
  builder.emitConst({ kind: "i32", value: RESUME_MODE[name] }, I32);

/** What the steps over one iteration's `record` are written with. */
function iterationParts(builder: IrFunctionBuilder, record: IrValueId, emitAwait: EmitAwait) {
  const valueSlot = builder.declareSlot("__async_iteration_value", { kind: "externref" });
  const doneSlot = builder.declareSlot("__async_iteration_done", { kind: "i32" });
  const member = (result: IrValueId, name: string): IrValueId => dynamicNamedPropertyRead(result, name, { builder });
  const setValue = (value: IrValueId): void => builder.emitSlotWrite(valueSlot, value);
  return {
    builder,
    record,
    emitAwait,
    is: (symbol: string): IrValueId => builder.emitCall(irRuntimeFuncRef(symbol), [record], irBool())!,
    ask: (symbol: string, { mode, received }: MethodCall): IrValueId =>
      builder.emitCall(irRuntimeFuncRef(symbol), [record, mode(), ...(received ? [received()] : [])], irDynamic())!,
    either: (cond: IrValueId, then: () => void, otherwise: () => void = () => {}): void =>
      builder.emitIfStmt({
        cond,
        then: builder.collectBodyInstrs(then),
        else: builder.collectBodyInstrs(otherwise),
      }),
    not: (value: IrValueId): IrValueId => builder.emitUnary("i32.eqz", value, I32),
    done: (): IrValueId => builder.emitSlotRead(doneSlot),
    value: (): IrValueId => builder.emitSlotReadAs(valueSlot, irDynamic()),
    setValue,
    readDone: (result: IrValueId): void =>
      builder.emitSlotWrite(doneSlot, builder.emitDynTruthy(member(result, "done"))),
    readValue: (result: IrValueId): void => setValue(member(result, "value")),
  };
}
type IterationParts = ReturnType<typeof iterationParts>;

/** The checked result object of `call`, whose raw answer settled as `awaited`. */
const answered = ({ ask }: IterationParts, call: MethodCall, awaited: IrValueId): IrValueId =>
  ask(IR_DYN_ASYNC_ITERATOR_ANSWER, { mode: call.mode, received: () => awaited });

/** The step of an async iterator. */
function asyncStep(parts: IterationParts, call: MethodCall, readsLastValue: boolean): void {
  const { ask, either, not, done, readDone, readValue, emitAwait } = parts;
  const result = answered(parts, call, emitAwait(ask(IR_DYN_ASYNC_ITERATOR_CALL, call)));
  readDone(result);
  if (readsLastValue) readValue(result);
  else either(not(done()), () => readValue(result));
}

/** AsyncIteratorClose of an async iterator, which awaits only the answer of a `return` it has. */
function asyncClose(parts: IterationParts, call: MethodCall): void {
  const { ask, either, not, is, emitAwait } = parts;
  const answer = ask(IR_DYN_ASYNC_ITERATOR_CALL, call);
  either(not(is(IR_DYN_ITERATOR_LACKS_METHOD)), () => answered(parts, call, emitAwait(answer)));
}

/**
 * The step of a sync iterator (AsyncFromSyncIteratorContinuation, §27.1.5.4): a rejected value of an unfinished `next`
 * or `throw` closes the iterator. A `return` it does not have answers without a job for a value.
 */
function fromSyncStep(parts: IterationParts, call: MethodCall): void {
  const { builder, record, ask, either, not, is, done, value, setValue, readDone, readValue, emitAwait } = parts;
  const closingSlot = builder.declareSlot("__async_iteration_closing", { kind: "i32" });
  const errorSlot = builder.declareSlot("__async_iteration_error", { kind: "externref" });
  const awaitResultObject = (): IrValueId => emitAwait(builder.emitDynUndefined(JS_TAG_IDS.Undefined));
  builder.emitSlotWrite(closingSlot, builder.emitConst({ kind: "i32", value: 0 }, I32));
  const body = builder.collectBodyInstrs(() => {
    const result = ask(IR_DYN_SYNC_ITERATOR_CALL, call);
    readDone(result);
    readValue(result);
    either(not(is(IR_DYN_ITERATOR_LACKS_METHOD)), () => {
      const goesOn = builder.emitBinary("i32.ne", call.mode(), modeOf(builder, "return"), I32);
      builder.emitSlotWrite(closingSlot, builder.emitBinary("i32.and", not(done()), goesOn, I32));
      setValue(emitAwait(value()));
    });
  });
  const caught = builder.collectBodyInstrs(() => {
    either(builder.emitSlotRead(closingSlot), () =>
      builder.emitCall(irRuntimeFuncRef(IR_DYN_ITERATOR_CLOSE_THROW), [record], null),
    );
    awaitResultObject();
    builder.emitThrow(builder.emitSlotReadAs(errorSlot, irDynamic()));
  });
  builder.emitTry({ body, catchClause: { payloadSlot: errorSlot, body: caught } });
  awaitResultObject();
}

/** GetIterator(`iterable`, async) (§7.4.4) by the helper `open`, and the steps of its iteration. */
export function openAsyncIteration(
  builder: IrFunctionBuilder,
  iterable: IrValueId,
  emitAwait: EmitAwait,
  open: string = IR_DYN_ASYNC_ITERATOR_OPEN,
): AsyncIteration {
  const record = builder.emitCall(irRuntimeFuncRef(open), [iterable], irDynamic())!;
  const parts = iterationParts(builder, record, emitAwait);
  const byKind = (ofAsync: () => void, ofSync: () => void): void =>
    parts.either(parts.is(IR_DYN_ASYNC_ITERATION), ofAsync, ofSync);
  const closing: MethodCall = { mode: () => modeOf(builder, "return") };
  return {
    opened: record,
    isArrayLike: () => parts.is(IR_DYN_ITERATION_ARRAY_LIKE),
    step: (call, readsLastValue) =>
      byKind(
        () => asyncStep(parts, call, readsLastValue),
        () => fromSyncStep(parts, call),
      ),
    close: () =>
      byKind(
        () => asyncClose(parts, closing),
        () => fromSyncStep(parts, closing),
      ),
    done: parts.done,
    value: parts.value,
  };
}

/** Run `steps` over the async iteration of the dynamic `iterable` ({@link runAsyncIteration}). */
export function iterateAsync(
  builder: IrFunctionBuilder,
  iterable: IrValueId,
  emitAwait: EmitAwait,
  steps: (iteration: DynamicIteration) => void,
): void {
  runAsyncIteration(builder, openAsyncIteration(builder, iterable, emitAwait), steps);
}

/**
 * Run `steps` over the opened `iteration` (§14.7.5.6-7): a throw out of a step of the source closes the iterator and wins
 * over what the close throws, any other exit closes it too. What runs before the first step, the protocol's own throws,
 * and the end leave nothing to close.
 */
export function runAsyncIteration(
  builder: IrFunctionBuilder,
  iteration: AsyncIteration,
  steps: (iteration: DynamicIteration) => void,
): void {
  const slot = (name: string): number => builder.declareSlot(name, { kind: "i32" });
  const openSlot = slot("__async_iteration_open");
  const threwSlot = slot("__async_iteration_threw");
  const errorSlot = builder.declareSlot("__iteration_error", { kind: "externref" });
  const closeErrorSlot = builder.declareSlot("__async_close_error", { kind: "externref" });
  const set = (flag: number, value: 0 | 1): void =>
    builder.emitSlotWrite(flag, builder.emitConst({ kind: "i32", value }, I32));
  const rethrow = (payload: number): void => builder.emitThrow(builder.emitSlotReadAs(payload, irDynamic()));
  set(openSlot, 0);
  set(threwSlot, 0);
  const step = (): IrValueId => {
    set(openSlot, 0);
    iteration.step({ mode: () => modeOf(builder, "next") }, false);
    builder.emitSlotWrite(openSlot, builder.emitUnary("i32.eqz", iteration.done(), I32));
    return builder.emitSlotReadAs(openSlot, irBool());
  };
  const body = builder.collectBodyInstrs(() => steps({ step, value: iteration.value }));
  const caught = builder.collectBodyInstrs(() => {
    set(threwSlot, 1);
    rethrow(errorSlot);
  });
  const closing = builder.collectBodyInstrs(iteration.close);
  const closeThrew = builder.collectBodyInstrs(() => {
    const first = builder.emitUnary("i32.eqz", builder.emitSlotRead(threwSlot), I32);
    builder.emitIfStmt({ cond: first, then: builder.collectBodyInstrs(() => rethrow(closeErrorSlot)), else: [] });
  });
  const finallyBody = builder.collectBodyInstrs(() => {
    const close = builder.collectBodyInstrs(() =>
      builder.emitTry({ body: closing, catchClause: { payloadSlot: closeErrorSlot, body: closeThrew } }),
    );
    builder.emitIfStmt({ cond: builder.emitSlotRead(openSlot), then: close, else: [] });
  });
  builder.emitTry({ body, catchClause: { payloadSlot: errorSlot, body: caught }, finallyBody });
}

/**
 * `yield* iterable` in an async generator, which yields the *value* of each result as it is, without the await of a
 * `yield`.
 */
export function delegateAsync(
  builder: IrFunctionBuilder,
  iterable: IrValueId,
  emitAwait: EmitAwait,
  complete: (value: IrValueId) => void,
): IrValueId {
  const { step, done, value } = openAsyncIteration(builder, iterable, emitAwait);
  const open = (call: DelegatedCall) => ({
    step: () => {
      step(call, true);
      return done();
    },
    yielded: value,
    value,
  });
  return delegate(builder, open, complete);
}
