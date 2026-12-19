// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { irVal, type IrValueId } from "../nodes.js";

/**
 * Define `key` on the realm object `target` as an own data property holding `value`, with the attributes of
 * `descriptorWord` (`shared/contracts/descriptor-word.ts`): no setter or prototype property is consulted. The three
 * operands are external references.
 */
export function emitDefineDataProperty(
  builder: IrFunctionBuilder,
  target: IrValueId,
  key: IrValueId,
  value: IrValueId,
  descriptorWord: number,
): void {
  const word = builder.emitConst({ kind: "f64", value: descriptorWord }, irVal({ kind: "f64" }));
  builder.emitCall(irIntrinsicFuncRef("js.object.define-data"), [target, key, value, word], null);
}
