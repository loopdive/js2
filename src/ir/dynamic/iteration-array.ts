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

/**
 * A rest element (§8.6.2 BindingRestElement): a new realm array of the values the steps from position `from` on yield,
 * each one created as an own data property (CreateDataPropertyOrThrow), so a setter on %Array.prototype% is not called.
 */
export function arrayRest(steps: IterationSteps, from: number, builder: IrFunctionBuilder): IrValueId {
  const number = (value: number) => builder.emitConst({ kind: "f64", value }, F64);
  const zero = number(0);
  const rest = builder.emitCall(irRuntimeFuncRef(ARRAY_LITERAL_HELPER), [zero], irDynamic())!;
  const count = builder.declareSlot("__iteration_count", { kind: "f64" });
  builder.emitSlotWrite(count, zero);
  const countPlus = (value: number) => builder.emitBinary("f64.add", builder.emitSlotRead(count), number(value), F64);
  const position = () => countPlus(from);

  let condValue!: IrValueId;
  const cond = builder.collectBodyInstrs(() => {
    condValue = steps.step(position);
  });
  const body = builder.collectBodyInstrs(() => {
    const element = builder.emitCoerceToExternref(steps.value(position));
    const array = builder.emitCoerceToExternref(rest);
    builder.emitCall(irIntrinsicFuncRef("js.object.create-index"), [array, builder.emitSlotRead(count), element], null);
  });
  // The count moves in the loop's update (main's #8344).
  const update = builder.collectBodyInstrs(() => builder.emitSlotWrite(count, countPlus(1)));
  builder.emitForLoop({ cond, condValue, body, update, loopLabel: builder.freshLoopLabel() });
  return rest;
}
