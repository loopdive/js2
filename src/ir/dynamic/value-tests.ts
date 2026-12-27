// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Conditions on dynamic values that several lowerings ask, each a branded boolean. */
import type { IrFunctionBuilder } from "../builder.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";
import { boxedString } from "../objects/boxed-constants.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";

export const isUndefined = (b: IrFunctionBuilder, value: IrValueId): IrValueId =>
  b.emitTagTest(value, JS_TAG_IDS.Undefined);

export const not = (b: IrFunctionBuilder, condition: IrValueId): IrValueId =>
  b.emitUnary("i32.eqz", condition, irBool());

export const isFunction = (b: IrFunctionBuilder, value: IrValueId): IrValueId =>
  b.emitDynEq(b.emitBox(b.emitDynTypeof(value), irDynamic(JS_TAG_IDS.String)), boxedString(b, "function"), {
    loose: false,
    negate: false,
  });
