// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { emitDefineDataProperty } from "../objects/define-data-property.js";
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

  // The index key as an external reference: the string and its conversion stay in one generator helper, so only
  // the reference has to survive an iterator value read that suspends.
  const key = () =>
    builder.emitCoerceToExternref(
      builder.emitDynToString(builder.emitBox(builder.emitSlotRead(count), irDynamic(JS_TAG_IDS.NumberF64))),
    );
  const define = (keyRef: IrValueId, value: IrValueId) =>
    emitDefineDataProperty(
      builder,
      builder.emitCoerceToExternref(rest),
      keyRef,
      builder.emitCoerceToExternref(value),
      FULL_DATA_DESCRIPTOR,
    );
  const advance = () => {
    const one = builder.emitConst({ kind: "f64", value: 1 }, F64);
    builder.emitSlotWrite(count, builder.emitBinary("f64.add", builder.emitSlotRead(count), one, F64));
  };
  const append = (value: IrValueId) => {
    define(key(), value);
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
    // The key reference is made before the value read, and the count moves in the loop's update (main's #8344).
    const body = builder.collectBodyInstrs(() => {
      const keyRef = key();
      define(keyRef, steps.value(position));
    });
    const update = builder.collectBodyInstrs(advance);
    builder.emitForLoop({ cond, condValue, body, update, loopLabel: builder.freshLoopLabel() });
  };
  return { array: rest, append, consume, length: () => builder.emitSlotRead(count) };
}
