// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { ARRAY_LITERAL_HELPER } from "../program/dynamic-realm-calls.js";

const F64 = irVal({ kind: "f64" });

/**
 * How an array pattern steps its source's iterator (§8.6.3 IteratorBindingInitialization), at the position of the
 * value a step yields: a realm array's walk reads that index, an iteration by the protocol (`dynamic-iteration.ts`)
 * does not ask it.
 */
export interface IterationSteps {
  /** IteratorStep: whether a value comes; once none came, none comes again. */
  readonly step: (at: () => IrValueId) => IrValueId;
  /** IteratorValue of the step that came at the same position. */
  readonly value: (at: () => IrValueId) => IrValueId;
}

/** Collect values as own data properties, bypassing inherited index setters for both rest and spread. */
export function iterationArray(builder: IrFunctionBuilder) {
  const zero = builder.emitConst({ kind: "f64", value: 0 }, F64);
  const rest = builder.emitCall(irRuntimeFuncRef(ARRAY_LITERAL_HELPER), [zero], irDynamic())!;
  const count = builder.declareSlot("__iteration_count", { kind: "f64" });
  builder.emitSlotWrite(count, zero);

  /** `value` created at the count, which the caller then moves. */
  const create = (value: IrValueId) => {
    const element = builder.emitCoerceToExternref(value);
    builder.emitCall(
      irIntrinsicFuncRef("js.object.create-index"),
      [builder.emitCoerceToExternref(rest), builder.emitSlotRead(count), element],
      null,
    );
  };
  const advance = () => {
    const one = builder.emitConst({ kind: "f64", value: 1 }, F64);
    builder.emitSlotWrite(count, builder.emitBinary("f64.add", builder.emitSlotRead(count), one, F64));
  };
  const append = (value: IrValueId) => {
    create(value);
    advance();
  };
  const consume = (steps: IterationSteps, from = 0) => {
    const position = () =>
      builder.emitBinary(
        "f64.add",
        builder.emitSlotRead(count),
        builder.emitConst({ kind: "f64", value: from }, F64),
        F64,
      );
    let condValue!: IrValueId;
    const cond = builder.collectBodyInstrs(() => {
      condValue = steps.step(position);
    });
    // The count moves in the loop's update (main's #8344).
    const body = builder.collectBodyInstrs(() => create(steps.value(position)));
    const update = builder.collectBodyInstrs(advance);
    builder.emitForLoop({ cond, condValue, body, update, loopLabel: builder.freshLoopLabel() });
  };
  return { array: rest, append, consume, length: () => builder.emitSlotRead(count) };
}
