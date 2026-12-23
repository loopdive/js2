// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8539) Every requirement check and native ABI plan asks for the SSA types of a prepared function. They come from a
// walk of the whole body and are a pure function of it, so the walk runs once per function that can no longer change.
import type { IrFunction, IrType, IrValueId } from "../core/nodes.js";
import { nativeAsyncCallableValueTypes } from "../runtime/native-async-callables.js";
import { settledChecks } from "./settled-verdict.js";

const valueTypes = settledChecks<IrFunction, ReadonlyMap<IrValueId, IrType>>();

export function preparedValueTypes(fn: IrFunction): ReadonlyMap<IrValueId, IrType> {
  return valueTypes.check(fn, () => nativeAsyncCallableValueTypes(fn));
}
