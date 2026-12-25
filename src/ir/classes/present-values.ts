// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9411) An operation on undefined or null throws, so whatever comes after it has a value that is neither. The
 * operation is a call, and nothing in the module says that it does not return: a `throw` behind it does, and each later
 * test of the same reference is then decided.
 */
import type { IrFunctionBuilder } from "../builder.js";
import { emitNullishTest } from "../control-flow/logical-select.js";
import type { IrValueId } from "../core/nodes.js";
import { presentReference } from "./sealed-values.js";

/** `value` where it is neither undefined nor null, for which `operation` throws. */
export function throwIfNullish(builder: IrFunctionBuilder, value: IrValueId, operation: () => void): IrValueId {
  const cond = emitNullishTest(builder, value);
  const then = builder.collectBodyInstrs(() => {
    operation();
    builder.emitThrow(builder.emitCoerceToExternref(builder.emitDynUndefined()));
  });
  builder.emitIfStmt({ cond, then, else: [] });
  return presentReference(builder, value);
}
