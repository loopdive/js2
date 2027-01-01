// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Constants of the lowering, as dynamic values and in the form that the kind of the value has. */
import type { IrFunctionBuilder } from "../builder.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";

export const boxedString = (b: IrFunctionBuilder, value: string): IrValueId =>
  b.emitBox(b.emitStringConst(value), irDynamic(JS_TAG_IDS.String));

export const boxedBoolean = (b: IrFunctionBuilder, value: boolean): IrValueId =>
  b.emitBox(b.emitConst({ kind: "bool", value }, irBool()), irDynamic(JS_TAG_IDS.Boolean));

const EXTERNREF = irVal({ kind: "externref" });

export const boxedNull = (b: IrFunctionBuilder): IrValueId =>
  b.emitBox(b.emitConst({ kind: "null", ty: EXTERNREF }, EXTERNREF), irDynamic(JS_TAG_IDS.Null));

export function emitConstant(b: IrFunctionBuilder, value: number | boolean | null): IrValueId {
  if (value === null) return boxedNull(b);
  if (typeof value === "number") return b.emitConst({ kind: "f64", value }, irVal({ kind: "f64" }));
  return b.emitConst({ kind: "bool", value }, irBool());
}
