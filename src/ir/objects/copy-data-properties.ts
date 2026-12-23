// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import type { IrValueId } from "../nodes.js";
import { COPY_DATA_PROPERTIES_HELPER } from "../program/dynamic-realm-calls.js";

/**
 * CopyDataProperties (§7.3.26), the one operation an object spread (`{...source}`, §13.2.5.5) and an object rest
 * element (`{a, ...rest} = source`, §14.3.3.2 and §13.15.5.4) run: copy the own enumerable properties of the dynamic
 * `source` onto the realm object `target` (an external reference), skipping the keys `excluded` (the dynamic values an
 * object pattern read before its rest element). The dynamic-value legalization writes the operation
 * (`program/dynamic-copy-properties.ts`).
 */
export function emitCopyDataProperties(
  builder: IrFunctionBuilder,
  target: IrValueId,
  source: IrValueId,
  excluded: readonly IrValueId[] = [],
): void {
  builder.emitCall(irRuntimeFuncRef(COPY_DATA_PROPERTIES_HELPER), [target, source, ...excluded], null);
}
