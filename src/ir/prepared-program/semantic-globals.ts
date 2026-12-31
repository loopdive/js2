// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { PreparedIrProgramInvariantError } from "../program/errors.js";
import type { TypedIrProgramInput } from "../program/input-contracts.js";
import type { IrProgramSourcePreparation } from "./program-source.js";

/** Read only an explicitly selected own data field; never evaluate a getter. */
export function sourceDataField<T extends object, K extends keyof T>(object: T, key: K): T[K] {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  if (!descriptor || !("value" in descriptor))
    throw new PreparedIrProgramInvariantError(
      "invalid-prepared-data",
      `source capture requires own data field ${String(key)}`,
    );
  return descriptor.value;
}

/** Drop the scanner's declarations and checker symbols before retaining semantic globals. */
export function semanticGlobals(sourceGlobals: IrProgramSourcePreparation["globals"]) {
  if (!Array.isArray(sourceGlobals) || Object.getPrototypeOf(sourceGlobals) !== Array.prototype)
    throw new PreparedIrProgramInvariantError(
      "invalid-prepared-data",
      "source capture requires an ordinary globals array",
    );
  const length = sourceDataField(sourceGlobals, "length");
  for (const key of Reflect.ownKeys(sourceGlobals)) {
    if (key !== "length" && (typeof key !== "string" || !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= length))
      throw new PreparedIrProgramInvariantError(
        "invalid-prepared-data",
        "source capture cannot omit extra globals array properties",
      );
  }
  const globals: TypedIrProgramInput["globals"][number][] = [];
  for (let index = 0; index < length; index++) {
    const entry = sourceDataField(sourceGlobals, index);
    const binding = sourceDataField(entry, "binding");
    const identity = sourceDataField(entry, "identity");
    globals.push({
      binding: {
        globalRef: sourceDataField(binding, "globalRef"),
        tdzGlobalRef: sourceDataField(binding, "tdzGlobalRef"),
        type: sourceDataField(binding, "type"),
      },
      identity: {
        sourceId: sourceDataField(identity, "sourceId"),
        storageOwnerUnitId: sourceDataField(identity, "storageOwnerUnitId"),
      },
    });
  }
  return globals;
}
