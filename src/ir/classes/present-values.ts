// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9411) An operation on undefined or null throws, so whatever comes after it has a value that is neither. The
 * operation is a call, and nothing in the module says that it does not return: a `throw` behind it does, and each later
 * test of the same reference is then decided.
 */
import type { IrFunctionBuilder } from "../builder.js";
import { emitNullishTest } from "../control-flow/logical-select.js";
import type { IrValueId } from "../core/nodes.js";
import { I32, type StructShape } from "./sealed-shapes.js";
import { isReference, presentReference, shownInstance } from "./sealed-values.js";

/** `value` where it is neither undefined nor null, for which `operation` throws. */
export function throwIfNullish(builder: IrFunctionBuilder, value: IrValueId, operation: () => void): IrValueId {
  endIf(builder, emitNullishTest(builder, value), operation);
  return presentReference(builder, value);
}

/** The same for a value that is an instance of `target` otherwise: one test shows both. */
export function throwUnlessInstance(
  builder: IrFunctionBuilder,
  value: IrValueId,
  target: StructShape,
  operation: () => void,
): IrValueId {
  if (isReference(builder, value)) return throwIfNullish(builder, value, operation);
  endIf(builder, builder.emitUnary("i32.eqz", builder.emitClassInstanceOf(value, target.shape), I32), operation);
  return shownInstance(builder, value, target);
}

function endIf(builder: IrFunctionBuilder, cond: IrValueId, operation: () => void): void {
  const then = builder.collectBodyInstrs(() => {
    operation();
    builder.emitThrow(builder.emitCoerceToExternref(builder.emitDynUndefined()));
  });
  builder.emitIfStmt({ cond, then, else: [] });
}
