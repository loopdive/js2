// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8973) What the protocols a coroutine's frame runs itself (`async-iteration.ts`, `async-disposal.ts`) are written with.
import type { IrFunctionBuilder } from "../builder.js";
import { irVal, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";

/** Suspend the frame until `value` settles; the result is what it is resumed with. */
export type EmitAwait = (value: IrValueId) => IrValueId;

/** The {@link EmitAwait} of a frame that `cx` lowers: an async generator's marks its awaits apart from its yields. */
export const awaitIn =
  (cx: { readonly builder: IrFunctionBuilder; readonly asyncGenerator?: boolean }): EmitAwait =>
  (value) =>
    cx.builder.emitGenYield(value, cx.asyncGenerator ? { mark: "awaited" } : {});

/** An `if` statement of `builder`. */
export const eitherIn =
  (builder: IrFunctionBuilder) =>
  (cond: IrValueId, then: () => void, otherwise: () => void = () => {}): void =>
    builder.emitIfStmt({
      cond,
      then: builder.collectBodyInstrs(then),
      else: builder.collectBodyInstrs(otherwise),
    });

const I32 = irVal({ kind: "i32" });

/** A flag of the frame, which its slot keeps over the awaits. */
export function flagIn(builder: IrFunctionBuilder, name: string) {
  const slot = builder.declareSlot(name, { kind: "i32" });
  const write = (value: IrValueId): void => builder.emitSlotWrite(slot, value);
  const not = (value: IrValueId): IrValueId => builder.emitUnary("i32.eqz", value, I32);
  return {
    write,
    set: (value: 0 | 1): void => write(builder.emitConst({ kind: "i32", value }, I32)),
    read: (): IrValueId => builder.emitSlotReadAs(slot, irBool()),
    isClear: (): IrValueId => not(builder.emitSlotRead(slot)),
  };
}
