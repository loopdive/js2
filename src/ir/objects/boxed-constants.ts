// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** String and Boolean constants of the lowering as dynamic values. */
import type { IrFunctionBuilder } from "../builder.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";

export const boxedString = (b: IrFunctionBuilder, value: string): IrValueId =>
  b.emitBox(b.emitStringConst(value), irDynamic(JS_TAG_IDS.String));

export const boxedBoolean = (b: IrFunctionBuilder, value: boolean): IrValueId =>
  b.emitBox(b.emitConst({ kind: "bool", value }, irBool()), irDynamic(JS_TAG_IDS.Boolean));
