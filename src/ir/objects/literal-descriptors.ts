// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { DESCRIPTOR_WORD, FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { asVal, irVal, irDynamic, type IrValueId } from "../nodes.js";
import { demoteToLegacy } from "../outcomes.js";
import { emitDefineDataProperty } from "./define-data-property.js";

const external = irVal({ kind: "externref" });

export function createLiteralObject(builder: IrFunctionBuilder): IrValueId {
  const object = builder.emitCall(irIntrinsicFuncRef("js.object.create-default"), [], external);
  if (object === null) throw new Error("ordinary object constructor returned no value");
  return object;
}

export function defineLiteralAccessor(
  builder: IrFunctionBuilder,
  object: IrValueId,
  key: IrValueId,
  closure: IrValueId,
  getter: boolean,
): void {
  const type = builder.typeOf(closure);
  if (type.kind !== "closure") throw new Error("ordinary accessor did not produce a closure");
  const callable = builder.emitCoerceToExternref(builder.emitCallablePack(closure, type.signature));
  // Presence bits, not placeholder identity, decide whether the other half
  // is supplied. A later getter/setter definition preserves its sibling.
  const absent = builder.emitConst({ kind: "null", ty: external }, external);

  const d = DESCRIPTOR_WORD;
  const value =
    d.enumerable |
    d.configurable |
    d.enumerableSpecified |
    d.configurableSpecified |
    (getter ? d.getterSpecified : d.setterSpecified);
  const flags = builder.emitConst({ kind: "f64", value }, irVal({ kind: "f64" }));
  builder.emitCall(
    irIntrinsicFuncRef("js.object.define-accessor"),
    [object, key, getter ? callable : absent, getter ? absent : callable, flags],
    null,
  );
}

export function defineLiteralData(
  builder: IrFunctionBuilder,
  object: IrValueId,
  key: IrValueId,
  value: IrValueId,
  boxed: IrValueId | null,
): void {
  const type = builder.typeOf(value);
  if (type.kind === "closure") value = builder.emitCallablePack(value, type.signature);
  else if (boxed !== null) value = boxed;
  else if (asVal(type)?.kind === "f64") value = builder.emitBox(value, irDynamic(JS_TAG_IDS.NumberF64));
  else if (type.kind === "val" && type.val.kind === "i32" && type.val.boolean === true)
    value = builder.emitBox(value, irDynamic(JS_TAG_IDS.Boolean));
  else if (type.kind === "val" && type.val.kind !== "externref" && type.val.kind !== "ref_extern")
    demoteToLegacy("body-shape-rejected", "ordinary descriptor value has no exact boxing contract");
  value = builder.emitCoerceToExternref(value);
  emitDefineDataProperty(builder, object, key, value, FULL_DATA_DESCRIPTOR);
}
