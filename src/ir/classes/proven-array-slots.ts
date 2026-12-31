// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9944, #9979) What the loops of the methods of a proven array keep from one element to the next. */
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { irDynamic } from "../core/types.js";
import { irBool } from "../numeric/boolean-brand.js";
import { newSlot, type Slot } from "../lowering/slots.js";
import { number } from "./proven-array-keys.js";
import { declareEmptyLocal, declareSealedLocal, readSealedLocal, writeSealedLocal } from "./sealed-locals.js";
import type { SlotStorage } from "./sealed-shapes.js";
import { boxed } from "./sealed-values.js";

/** One for a value of any type, or as `storage` says. It starts as undefined without `start`. */
export function slotOf(
  builder: IrFunctionBuilder,
  name: string,
  storage: SlotStorage | undefined,
  start?: IrValueId,
): Slot {
  if (!storage) return dynamicSlot(builder, name, start ?? builder.emitDynUndefined());
  const { slotIndex } =
    start === undefined
      ? declareEmptyLocal(builder, name, storage, (initialize) => initialize())
      : declareSealedLocal(builder, name, storage, start);
  return {
    read: () => readSealedLocal(builder, slotIndex, storage),
    write: (value) => writeSealedLocal(builder, slotIndex, storage, value),
  };
}

/** One for any value. */
export function dynamicSlot(builder: IrFunctionBuilder, name: string, start: IrValueId): Slot {
  const index = builder.declareSlot(name, { kind: "externref" });
  const write = (value: IrValueId) =>
    builder.emitSlotWrite(index, builder.emitCoerceToExternref(boxed(builder, value)));
  write(start);
  return { read: () => builder.emitSlotReadAs(index, irDynamic()), write };
}

/** The index that a search finds: -1 until then. */
export const noPlace = (builder: IrFunctionBuilder): Slot => newSlot(builder, "__place", "f64", number(builder, -1));

/** Whether a search has found that index. */
export const isPlace = (builder: IrFunctionBuilder, index: IrValueId): IrValueId =>
  builder.emitBinary("f64.ge", index, number(builder, 0), irBool());
