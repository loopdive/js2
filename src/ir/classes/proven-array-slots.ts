// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9944, #9979) What the loops of the methods of a proven array keep from one element to the next. */
import type { FieldType } from "../analysis/object-flow/sealed-layouts.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { irDynamic } from "../core/types.js";
import { irBool } from "../numeric/boolean-brand.js";
import { number } from "./proven-array-keys.js";
import { declareEmptyLocal, declareSealedLocal, readSealedLocal, typed, writeSealedLocal } from "./sealed-locals.js";
import type { SealedShapes } from "./sealed-shapes.js";
import { boxed } from "./sealed-values.js";

export interface Slot {
  read(): IrValueId;
  write(value: IrValueId): void;
}

/** One for a number. */
export function slot(builder: IrFunctionBuilder, name: string, start: IrValueId): Slot {
  const index = builder.declareSlot(name, { kind: "f64" });
  const write = (value: IrValueId) => builder.emitSlotWrite(index, value);
  write(start);
  return { read: () => builder.emitSlotRead(index), write };
}

/** One for the values of the type, each in the form that `sealed-locals.ts` has for a local with it. It starts empty without `start`. */
export function slotOf(
  builder: IrFunctionBuilder,
  name: string,
  type: FieldType,
  { storageOf }: SealedShapes,
  start?: IrValueId,
): Slot {
  const storage = typed(storageOf(type));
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
export const noPlace = (builder: IrFunctionBuilder): Slot => slot(builder, "__place", number(builder, -1));

/** Whether a search has found that index. */
export const isPlace = (builder: IrFunctionBuilder, index: IrValueId): IrValueId =>
  builder.emitBinary("f64.ge", index, number(builder, 0), irBool());
