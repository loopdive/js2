// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8386) Async generators (§27.6) in the dynamic-value legalization. The object a program sees holds a record
 * (`dynamic-async-generator-queue.ts`):
 * the coroutine that runs the body, a frame object no program reaches, the generator's state and its queue of requests,
 * each a call of `next`, `return` or `throw` with the promise it answered. Three anonymous built-ins over the record
 * drive it: `serve` starts the next request the state allows, `resume` runs the
 * coroutine and acts on how it stops, and `settle` answers the head request of a generator whose body is done
 * (AsyncGeneratorCompleteStep). A resumption goes through Await's reactions to `resume` or `settle` again.
 */
import { RESUME_MODE } from "../../shared/contracts/frame-auxiliaries.js";
import { ASYNC_GENERATOR_FUNCTIONS } from "../../shared/contracts/promise-members.js";
import type { GeneratorMethod } from "../../runtime/contracts/native-realm-catalog.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall, InPlaceCall } from "./builtin-method-algorithms.js";
import { REALM_BRAND } from "./builtin-prototype-keys.js";
import { awaitValue } from "./dynamic-async-functions.js";
import { requireReceiverBrand } from "./dynamic-builtin-methods.js";
import {
  GENERATOR_STATE,
  RECORD,
  REQUEST,
  completeStep,
  enqueueRequest,
  fields,
  numberAt,
} from "./dynamic-async-generator-queue.js";
import { readSlot, writeSlot } from "./dynamic-index-loop.js";
import { pendingPromise } from "./dynamic-host-callbacks.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import type { PromiseAlgorithm } from "./dynamic-promise.js";
import { callWith, createResolvingFunctions } from "./dynamic-promise-jobs.js";
import { argumentOf, attempt, callbackCall, operand, realmCall, vectorOf } from "./dynamic-realm-calls.js";
import { I32 } from "./dynamic-value-chains.js";
import { CARRIER, booleanConst, booleanOf, carried, numberConst, statementIf } from "./dynamic-value-types.js";

type Driver = keyof typeof ASYNC_GENERATOR_FUNCTIONS;

/** Call the driver `kind` with `args`: the record and, but for `serve`, a boxed mode and a value. */
function drive(b: ObjectStaticBuilders, instr: IrInstr, kind: Driver, args: readonly IrValueId[]): IrInstr[] {
  const [target, absent] = [b.fresh(), b.fresh()];
  return [
    ...b.realmIntrinsic(ASYNC_GENERATOR_FUNCTIONS[kind].id, target),
    b.intrinsic(instr, "js.value.undefined", [], absent),
    ...callbackCall(b, instr, "async generator", target, absent, args, b.fresh()),
  ];
}

/** Await(`value`), then `kind` with the settled value: in `fulfilled` mode, or as a throw where it rejected. */
function awaitThen(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  kind: Driver,
  record: IrValueId,
  fulfilled: number,
  value: IrValueId,
): IrInstr[] {
  const f = fields(b, instr);
  const driver = ASYNC_GENERATOR_FUNCTIONS[kind];
  const [settled, thrown] = [f.boxed(fulfilled), f.boxed(RESUME_MODE.throw)];
  return [
    ...settled.instrs,
    ...thrown.instrs,
    ...awaitValue(b, instr, value, [driver, [record, settled.value]], [driver, [record, thrown.value]]),
  ];
}

/**
 * `resume(record, mode, value)`: run the coroutine with `value` in `mode` and act on how it stops. An `await` waits for
 * its operand and resumes; a `yield` answers the head request and serves the next one; the end of the body, or a throw
 * out of it, settles.
 */
function resume(b: ObjectStaticBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] {
  const [record, mode, sent] = args as [IrValueId, IrValueId, IrValueId];
  const f = fields(b, instr);
  const coroutine = argumentOf(b, record, RECORD.coroutine);
  const number = f.numberOf(mode);
  const [completed, threw] = [f.boxed(RESUME_MODE.next), f.boxed(RESUME_MODE.throw)];
  const [selector, value, awaited, done, thrown] = Array.from({ length: 5 }, b.fresh);
  return [
    ...coroutine.instrs,
    ...number.instrs,
    { kind: "unary", op: "i32.trunc_sat_f64_s", rand: number.value, result: selector, resultType: I32 },
    attempt(
      b,
      "async generator error",
      [
        realmCall("js.object.generator-resume", [coroutine.value, sent, selector], value),
        realmCall("js.object.generator-awaited", [coroutine.value], awaited),
        statementIf(awaited, awaitThen(b, instr, "resume", record, RESUME_MODE.next, value), [
          realmCall("js.object.generator-done", [coroutine.value], done),
          statementIf(
            done,
            [...completed.instrs, ...drive(b, instr, "settle", [record, completed.value, value])],
            [
              booleanConst(false, thrown),
              // The generator is still executing while its answer is read, whose `then` can call its methods (§27.6.3.8).
              ...completeStep(b, instr, record, thrown, value, false),
              ...f.enter(record, GENERATOR_STATE.suspendedYield),
              ...drive(b, instr, "serve", [record]),
            ],
          ),
        ]),
      ],
      (error) => [...threw.instrs, ...drive(b, instr, "settle", [record, threw.value, error])],
    ),
    b.intrinsic(instr, "js.value.undefined", [], result),
  ];
}

/** `settle(record, mode, value)`: the body is done; answer the head request, then the rest of the queue. */
function settle(b: ObjectStaticBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] {
  const [record, mode, value] = args as [IrValueId, IrValueId, IrValueId];
  const f = fields(b, instr);
  const number = f.numberOf(mode);
  const thrown = b.fresh();
  return [
    ...f.enter(record, GENERATOR_STATE.draining),
    ...number.instrs,
    ...f.is(number.value, RESUME_MODE.throw, thrown),
    ...completeStep(b, instr, record, thrown, value, true),
    ...drive(b, instr, "serve", [record]),
    b.intrinsic(instr, "js.value.undefined", [], result),
  ];
}

/** Start the head request of a coroutine that can run: a `return` awaits its value before it reaches the body. */
function startHead(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  record: IrValueId,
  mode: IrValueId,
  returns: IrValueId,
  value: IrValueId,
): IrInstr[] {
  return [
    ...fields(b, instr).enter(record, GENERATOR_STATE.executing),
    statementIf(
      returns,
      awaitThen(b, instr, "resume", record, RESUME_MODE.return, value),
      drive(b, instr, "resume", [record, mode, value]),
    ),
  ];
}

/**
 * Answer the head request of a generator whose body is done or never ran (AsyncGeneratorDrainQueue, §27.6.3.10): a
 * `return` awaits its value and settles with it, which goes on with the queue; `next` and `throw` are answered at once,
 * and `again` tells the loop to go on.
 */
function answerHead(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  record: IrValueId,
  mode: IrValueId,
  returns: IrValueId,
  value: IrValueId,
  again: IrInstr[],
): IrInstr[] {
  const f = fields(b, instr);
  const [thrown, sent, absent] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    ...f.enter(record, GENERATOR_STATE.draining),
    statementIf(returns, awaitThen(b, instr, "settle", record, RESUME_MODE.next, value), [
      ...f.is(mode, RESUME_MODE.throw, thrown),
      b.intrinsic(instr, "js.value.undefined", [], absent),
      b.branch(
        thrown,
        (r) => [carried(value, r)],
        (r) => [carried(absent, r)],
        sent,
        CARRIER,
      ),
      ...completeStep(b, instr, record, thrown, sent, true),
      ...again,
    ]),
  ];
}

/**
 * `serve(record)`: start the head request, while there is one and the requests are answered at once. A loop, so that a
 * long queue of a completed generator does not nest calls.
 */
function serve(b: ObjectStaticBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] {
  const [record] = args as [IrValueId];
  const f = fields(b, instr);
  const serving = b.slot("async generator serving", { kind: "f64" });
  const serveAgain = (more: boolean): IrInstr[] => {
    const flag = b.fresh();
    return [numberConst(more ? 1 : 0, flag), writeSlot(serving, flag)];
  };
  const [flag, more, empty, drained, atStart, atYield, sends, starts, runs, returns] = Array.from(
    { length: 10 },
    b.fresh,
  );
  const head = argumentOf(b, record, RECORD.head);
  const state = numberAt(b, f, record, RECORD.state);
  const boxedMode = argumentOf(b, head.value, REQUEST.mode);
  const mode = f.numberOf(boxedMode.value);
  const value = argumentOf(b, head.value, REQUEST.value);
  return [
    ...serveAgain(true),
    {
      kind: "while.loop",
      cond: [readSlot(serving, flag), ...f.is(flag, 1, more)],
      condValue: more,
      body: [
        ...serveAgain(false),
        ...head.instrs,
        ...state.instrs,
        f.isNothing(head.value, empty),
        statementIf(
          empty,
          [
            ...f.is(state.value, GENERATOR_STATE.draining, drained),
            statementIf(drained, f.enter(record, GENERATOR_STATE.completed)),
          ],
          [
            ...boxedMode.instrs,
            ...mode.instrs,
            ...value.instrs,
            ...f.is(mode.value, RESUME_MODE.return, returns),
            ...f.is(mode.value, RESUME_MODE.next, sends),
            ...f.is(state.value, GENERATOR_STATE.suspendedStart, atStart),
            ...f.is(state.value, GENERATOR_STATE.suspendedYield, atYield),
            booleanOf("i32.and", atStart, sends, starts),
            booleanOf("i32.or", atYield, starts, runs),
            statementIf(
              runs,
              startHead(b, instr, record, boxedMode.value, returns, value.value),
              answerHead(b, instr, record, mode.value, returns, value.value, serveAgain(true)),
            ),
          ],
        ),
      ],
      result: null,
      resultType: null,
    },
    b.intrinsic(instr, "js.value.undefined", [], result),
  ];
}

/**
 * The method `name` of %AsyncGeneratorPrototype% (§27.6.1.2-4): it answers a promise in any case, which a wrong
 * receiver rejects. Its request waits in the queue while the body runs or an earlier `return` is awaited.
 */
export function asyncGeneratorMethod(
  b: ObjectStaticBuilders,
  name: GeneratorMethod,
  call: InPlaceCall,
  result: IrValueId,
): IrInstr[] {
  const { instr, receiver } = call;
  const f = fields(b, instr);
  const promise = b.fresh();
  const resolving = createResolvingFunctions(b, instr, promise);
  const request = (r: IrValueId): IrInstr[] => {
    const [record, none, queued, running, draining, busy] = Array.from({ length: 6 }, b.fresh);
    const [mode, sent] = [f.boxed(RESUME_MODE[name]), operand(b, instr, call.args[0])];
    const state = numberAt(b, f, record, RECORD.state);
    return [
      realmCall("js.object.async-generator-record", [receiver], record),
      ...mode.instrs,
      ...sent.instrs,
      f.nothing(none),
      ...vectorOf(b, [mode.value, sent.value, resolving.resolve, resolving.reject, none], queued),
      ...enqueueRequest(b, instr, record, queued),
      ...state.instrs,
      ...f.is(state.value, GENERATOR_STATE.executing, running),
      ...f.is(state.value, GENERATOR_STATE.draining, draining),
      booleanOf("i32.or", running, draining, busy),
      statementIf(busy, [], drive(b, instr, "serve", [record])),
      b.intrinsic(instr, "js.value.undefined", [], r),
    ];
  };
  return [
    ...pendingPromise(b, instr, promise),
    ...resolving.instrs,
    attempt(
      b,
      "async generator receiver",
      requireReceiverBrand(b, call, REALM_BRAND.asyncGenerator, "[AsyncGenerator]", name, request, b.fresh()),
      (error) => callWith(b, instr, resolving.reject, error),
    ),
    carried(promise, result),
  ];
}

/** The drivers' algorithms. */
export const ASYNC_GENERATOR_ALGORITHMS: readonly PromiseAlgorithm[] = [
  { id: ASYNC_GENERATOR_FUNCTIONS.resume.id, algorithm: resume },
  { id: ASYNC_GENERATOR_FUNCTIONS.settle.id, algorithm: settle },
  { id: ASYNC_GENERATOR_FUNCTIONS.serve.id, algorithm: serve },
];
