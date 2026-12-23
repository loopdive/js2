// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8109) The iteration of a dynamic value that a for-of statement and an array binding pattern run on the Prepared
// path in a program that may iterate by the protocol (`iteratesByProtocol`): GetIterator, then the steps the source
// code interleaves, all in a `try` whose catch closes the iterator with a throw completion and rethrows, and whose
// finally closes it with a normal one (`break`, `return`, `continue` of an outer loop, the end of a pattern). A close
// does nothing once the record is done (`dynamic-iterator-record.ts`): after the last step, after a step that threw,
// and in the finally that follows the catch's close. (#8139) A `yield*` in a generator delegates to the iterator of
// its operand instead (`delegateDynamic`).
import { RESUME_MODE } from "../../shared/contracts/frame-auxiliaries.js";
import {
  IR_DYN_ITERATOR_CLOSE,
  IR_DYN_ITERATOR_CLOSE_THROW,
  IR_DYN_ITERATOR_DELEGATE,
  IR_DYN_ITERATOR_OPEN,
  IR_DYN_ITERATOR_STEP,
  IR_DYN_ITERATOR_VALUE,
} from "../../shared/contracts/dynamic-for-of-helper.js";
import { irBool } from "../numeric/boolean-brand.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { dynamicNamedPropertyRead } from "./dynamic-member-keys.js";
import { irDynamic, irVal, type IrType, type IrValueId } from "../nodes.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";

/** The steps of an iteration the source code interleaves. */
export interface DynamicIteration {
  /** IteratorStepValue: whether a value came; once none came, none comes again. */
  step(): IrValueId;
  /** The value the last step yielded. */
  value(): IrValueId;
}

/** Run `steps` over the iteration of the dynamic `iterable`, closing its iterator on every exit that leaves it open. */
export function iterateDynamic(
  builder: IrFunctionBuilder,
  iterable: IrValueId,
  steps: (iteration: DynamicIteration) => void,
): void {
  const record = builder.emitCall(irRuntimeFuncRef(IR_DYN_ITERATOR_OPEN), [iterable], irDynamic());
  const ask = (symbol: string, type: IrType | null) => builder.emitCall(irRuntimeFuncRef(symbol), [record], type);
  const body = builder.collectBodyInstrs(() =>
    steps({ step: () => ask(IR_DYN_ITERATOR_STEP, irBool())!, value: () => ask(IR_DYN_ITERATOR_VALUE, irDynamic())! }),
  );
  const payloadSlot = builder.declareSlot("__iteration_error", { kind: "externref" });
  const caught = builder.collectBodyInstrs(() => {
    ask(IR_DYN_ITERATOR_CLOSE_THROW, null);
    builder.emitThrow(builder.emitSlotReadAs(payloadSlot, irDynamic()));
  });
  const finallyBody = builder.collectBodyInstrs(() => ask(IR_DYN_ITERATOR_CLOSE, null));
  builder.emitTry({ body, catchClause: { payloadSlot, body: caught }, finallyBody });
}

/**
 * (#8139) `yield* iterable` in a generator (YieldExpression : yield * AssignmentExpression): GetIterator, then a loop
 * whose step passes what the generator received to the inner iterator's `next`, `throw` or `return`, as the generator
 * was resumed (`IR_DYN_ITERATOR_DELEGATE`), and while that result is not done, yields it as it is (a delegating
 * `gen.yield`). The done result's `value` is the answer, which `complete` returns from the generator where it answered
 * a `return`.
 */
export function delegateDynamic(
  builder: IrFunctionBuilder,
  iterable: IrValueId,
  complete: (value: IrValueId) => void,
): IrValueId {
  const i32 = irVal({ kind: "i32" });
  const modeConst = (value: number): IrValueId => builder.emitConst({ kind: "i32", value }, i32);
  const record = builder.emitCall(irRuntimeFuncRef(IR_DYN_ITERATOR_OPEN), [iterable], irDynamic());
  const received = builder.declareSlot("__delegation_received", { kind: "externref" });
  const mode = builder.declareSlot("__delegation_mode", { kind: "i32" });
  const answer = builder.declareSlot("__delegation_answer", { kind: "externref" });
  const readAnswer = (): IrValueId => builder.emitSlotReadAs(answer, irDynamic());
  builder.emitSlotWrite(received, builder.emitDynUndefined(JS_TAG_IDS.Undefined));
  builder.emitSlotWrite(mode, modeConst(RESUME_MODE.next));
  let proceed: IrValueId | undefined;
  const cond = builder.collectBodyInstrs(() => {
    const args = [record, builder.emitSlotRead(mode), builder.emitSlotReadAs(received, irDynamic())];
    builder.emitSlotWrite(answer, builder.emitCall(irRuntimeFuncRef(IR_DYN_ITERATOR_DELEGATE), args, irDynamic()));
    const done = builder.emitDynTruthy(dynamicNamedPropertyRead(readAnswer(), "done", { builder }));
    proceed = builder.emitUnary("i32.eqz", done, i32);
  });
  const body = builder.collectBodyInstrs(() =>
    builder.emitGenYield(readAnswer(), { delegation: { receivedSlot: received, modeSlot: mode }, mark: "delegated" }),
  );
  builder.emitWhileLoop({ cond, condValue: proceed!, body });
  const value = dynamicNamedPropertyRead(readAnswer(), "value", { builder });
  const returned = builder.emitBinary("i32.eq", builder.emitSlotRead(mode), modeConst(RESUME_MODE.return), i32);
  builder.emitIfStmt({ cond: returned, then: builder.collectBodyInstrs(() => complete(value)), else: [] });
  return value;
}
