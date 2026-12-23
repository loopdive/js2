// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8688) §19.2, Annex B.2.1: the global object's functions the realm holds as values. None has an algorithm: a call
 * through a value aborts.
 */
import type { RealmMethod } from "../../shared/contracts/realm-method.js";
import { callable, type NativeRealmIntrinsic } from "./realm-catalog-rows.js";

const GLOBAL_FUNCTIONS: readonly RealmMethod[] = [
  ["decodeURI", 1, ["ToString", "Decode"]],
  ["decodeURIComponent", 1, ["ToString", "Decode"]],
  ["encodeURI", 1, ["ToString", "Encode"]],
  ["encodeURIComponent", 1, ["ToString", "Encode"]],
  ["escape", 1, ["ToString"]],
  ["isFinite", 1, ["ToNumber"]],
  ["isNaN", 1, ["ToNumber"]],
  ["parseFloat", 1, ["ToString", "TrimString"]],
  ["parseInt", 2, ["ToString", "ToInt32", "TrimString"]],
  ["unescape", 1, ["ToString"]],
];
const globalFunctionId = (name: string): string => `%${name}%`;

/** The functions' catalog ids, by name. */
export const GLOBAL_FUNCTION_IDS: ReadonlyMap<string, string> = new Map(
  GLOBAL_FUNCTIONS.map(([name]) => [name, globalFunctionId(name)]),
);
export const GLOBAL_FUNCTION_ROWS: readonly NativeRealmIntrinsic[] = GLOBAL_FUNCTIONS.map(
  ([name, length, requires]) => {
    const id = globalFunctionId(name);
    return { ...callable(id, name, length, name, requires), heldWith: id };
  },
);
