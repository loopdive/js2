// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A record the lowering keeps in the realm: a null-prototype ordinary object that no program value reaches, whose
 * slots are data properties under names of the lowering's own. It serves where a value must outlive the function that
 * made it and pass through carriers, which a ref cell cannot.
 */
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { coerceIrValueToExternref } from "../dynamic/value-coercion.js";
import { emitDefineDataProperty } from "./define-data-property.js";

const slotKey = (b: IrFunctionBuilder, slot: string) => b.emitCoerceToExternref(b.emitStringConst(slot));

export const emitRecord = (b: IrFunctionBuilder): IrValueId =>
  b.emitCall(irIntrinsicFuncRef("js.object.create-null"), [], irDynamic())!;

export function setRecordSlot(b: IrFunctionBuilder, record: IrValueId, slot: string, value: IrValueId): void {
  const [target, held] = [record, value].map((each) => coerceIrValueToExternref(b, each));
  emitDefineDataProperty(b, target!, slotKey(b, slot), held!, FULL_DATA_DESCRIPTOR);
}

/** A slot's value, `undefined` while it is not set. */
export function recordSlot(b: IrFunctionBuilder, record: IrValueId, slot: string): IrValueId {
  const target = coerceIrValueToExternref(b, record);
  return b.emitCall(irIntrinsicFuncRef("js.object.get"), [target, slotKey(b, slot), target], irDynamic())!;
}
