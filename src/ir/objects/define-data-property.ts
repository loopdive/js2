// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { irVal, type IrValueId } from "../nodes.js";

const defineWith =
  (contract: "js.object.define-data" | "js.object.define-element-data") =>
  (builder: IrFunctionBuilder, target: IrValueId, key: IrValueId, value: IrValueId, descriptorWord: number): void => {
    const word = builder.emitConst({ kind: "f64", value: descriptorWord }, irVal({ kind: "f64" }));
    builder.emitCall(irIntrinsicFuncRef(contract), [target, key, value, word], null);
  };

/**
 * Define `key` on the realm object `target` as an own data property holding `value`, with the attributes of
 * `descriptorWord` (`shared/contracts/descriptor-word.ts`): no setter or prototype property is consulted. The three
 * operands are external references.
 */
export const emitDefineDataProperty = defineWith("js.object.define-data");

/** (#9125) The same on an ordinary or a function object the program can reach: a TypeError where it refuses. */
export const emitDefineElementData = defineWith("js.object.define-element-data");
