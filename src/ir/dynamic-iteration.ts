// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8109) The iteration of a dynamic value that a for-of statement and an array binding pattern run on the Prepared
// path in a program that may iterate by the protocol (`iteratesByProtocol`): GetIterator, then the steps the source
// code interleaves, all in a `try` whose catch closes the iterator with a throw completion and rethrows, and whose
// finally closes it with a normal one (`break`, `return`, `continue` of an outer loop, the end of a pattern). A close
// does nothing once the record is done (`dynamic-iterator-record.ts`): after the last step, after a step that threw,
// and in the finally that follows the catch's close.
import {
  IR_DYN_ITERATOR_CLOSE,
  IR_DYN_ITERATOR_CLOSE_THROW,
  IR_DYN_ITERATOR_OPEN,
  IR_DYN_ITERATOR_STEP,
  IR_DYN_ITERATOR_VALUE,
} from "../shared/contracts/dynamic-for-of-helper.js";
import { irBool } from "./boolean-brand.js";
import type { IrFunctionBuilder } from "./builder.js";
import { irRuntimeFuncRef } from "./callable-bindings.js";
import { irDynamic, type IrInstr, type IrType, type IrValueId } from "./nodes.js";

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

/** A loop over an iteration's values: its condition, which steps, and the element each round binds. */
export interface DynamicLoop {
  readonly cond: IrInstr[];
  readonly condValue: IrValueId;
  readonly element: () => IrValueId;
}

/** `loop` over the values of the dynamic `iterable` ({@link iterateDynamic}): a for-of statement. */
export function iterateDynamicLoop(
  builder: IrFunctionBuilder,
  iterable: IrValueId,
  loop: (frame: DynamicLoop) => void,
): void {
  iterateDynamic(builder, iterable, ({ step, value }) => {
    let condValue!: IrValueId;
    const cond = builder.collectBodyInstrs(() => {
      condValue = step();
    });
    loop({ cond, condValue, element: value });
  });
}
