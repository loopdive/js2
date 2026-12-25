// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrFunctionBuilder } from "../builder.js";
import { irDynamic, type IrValueId } from "../nodes.js";

/** Where a program needs a value the runtime cannot give: it stops there. */
export function emitUnsupportedValue(builder: IrFunctionBuilder): IrValueId {
  return builder.emitBox(builder.emitIntrinsic("js.value.unsupported", []), irDynamic());
}
