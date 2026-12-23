// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8386) The record an async generator object holds (§27.6.2) and its queue of requests (§27.6.3.4-5), which the
 * drivers of `dynamic-async-generators.ts` run on. Both are argument vectors, as a promise's reactions are; the queue is
 * a list linked through its requests.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { iterResult } from "./dynamic-generators.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callWith } from "./dynamic-promise-jobs.js";
import { argumentOf, realmCall } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, booleanConst, booleanOf, numberConst, statementIf } from "./dynamic-value-types.js";

/** The elements of a generator's record; `head` and `tail` are its first and last request, `head` null for none. */
export const RECORD = Object.freeze({ coroutine: 0, state: 1, head: 2, tail: 3 } as const);
/** The elements of a request: its resume mode, the value it sends, its promise's resolving functions, the next one. */
export const REQUEST = Object.freeze({ mode: 0, value: 1, resolve: 2, reject: 3, next: 4 } as const);
/**
 * [[AsyncGeneratorState]] (§27.6.2). `draining` is also the specification's *awaiting-return*: the body is done and the
 * queue is being answered.
 */
export const GENERATOR_STATE = Object.freeze({
  suspendedStart: 0,
  suspendedYield: 1,
  executing: 2,
  draining: 3,
  completed: 4,
} as const);

/** The reads and writes of one algorithm over the records it is given. */
export function fields(b: ObjectStaticBuilders, instr: IrInstr) {
  const boxed = (value: number) => {
    const [number, box] = [b.fresh(), b.fresh()];
    return { value: box, instrs: [numberConst(value, number), b.intrinsic(instr, "js.number.box", [number], box)] };
  };
  const store = (record: IrValueId, index: number, value: IrValueId): IrInstr[] => {
    const position = b.fresh();
    return [numberConst(index, position), realmCall("js.object.promise-record-set", [record, position, value])];
  };
  return {
    boxed,
    store,
    nothing: (result: IrValueId): IrInstr => ({
      kind: "const",
      value: { kind: "null", ty: CARRIER },
      result,
      resultType: CARRIER,
    }),
    isNothing: (value: IrValueId, result: IrValueId): IrInstr => ({
      kind: "unary",
      op: "ref.is_null",
      rand: value,
      result,
      resultType: BOOLEAN,
    }),
    numberOf: (box: IrValueId) => {
      const value = b.fresh();
      return { value, instrs: [b.intrinsic(instr, "js.number.unbox", [box], value)] };
    },
    enter: (record: IrValueId, state: number): IrInstr[] => {
      const next = boxed(state);
      return [...next.instrs, ...store(record, RECORD.state, next.value)];
    },
    is: (value: IrValueId, expected: number, result: IrValueId): IrInstr[] => {
      const constant = b.fresh();
      return [numberConst(expected, constant), booleanOf("f64.eq", value, constant, result)];
    },
  };
}
type Fields = ReturnType<typeof fields>;

/** The number the element `index` of `record` holds. */
export function numberAt(b: ObjectStaticBuilders, f: Fields, record: IrValueId, index: number) {
  const element = argumentOf(b, record, index);
  const number = f.numberOf(element.value);
  return { value: number.value, instrs: [...element.instrs, ...number.instrs] };
}

/**
 * AsyncGeneratorCompleteStep (§27.6.3.5): take the head request off the queue of `record` and settle its promise, with
 * the iterator result of `value` and `done`, or as a rejection where `thrown`.
 */
export function completeStep(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  record: IrValueId,
  thrown: IrValueId,
  value: IrValueId,
  done: boolean,
): IrInstr[] {
  const head = argumentOf(b, record, RECORD.head);
  const [resolve, reject, next] = [REQUEST.resolve, REQUEST.reject, REQUEST.next].map((index) =>
    argumentOf(b, head.value, index),
  );
  const [isDone, answer] = [b.fresh(), b.fresh()];
  return [
    ...head.instrs,
    ...next!.instrs,
    ...fields(b, instr).store(record, RECORD.head, next!.value),
    statementIf(
      thrown,
      [...reject!.instrs, ...callWith(b, instr, reject!.value, value)],
      [
        booleanConst(done, isDone),
        ...iterResult(b, instr, value, isDone, answer),
        ...resolve!.instrs,
        ...callWith(b, instr, resolve!.value, answer),
      ],
    ),
  ];
}

/** AsyncGeneratorEnqueue (§27.6.3.4): append `request` to the queue of `record`. */
export function enqueueRequest(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  record: IrValueId,
  request: IrValueId,
): IrInstr[] {
  const f = fields(b, instr);
  const [head, tail] = [argumentOf(b, record, RECORD.head), argumentOf(b, record, RECORD.tail)];
  const empty = b.fresh();
  return [
    ...head.instrs,
    f.isNothing(head.value, empty),
    statementIf(empty, f.store(record, RECORD.head, request), [
      ...tail.instrs,
      ...f.store(tail.value, REQUEST.next, request),
    ]),
    ...f.store(record, RECORD.tail, request),
  ];
}
