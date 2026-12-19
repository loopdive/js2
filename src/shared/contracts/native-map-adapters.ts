// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#4461) The externref-ABI adapters over the native `$Map` that backs an IR-owned module binding, shared below
 * codegen, which defines them (`ir-native-map.ts`), and the IR, which calls them (`from-ast.ts`).
 */
/** Allocate the native `$Map`. */
export const IR_NATIVE_MAP_NEW_FN = "__ir_map_new";
/** `map.get(numberKey)` with the IR's externref result ABI. */
export const IR_NATIVE_MAP_GET_NUM_FN = "__ir_map_get_num";
/** `map.set(numberKey, numberValue)`, returning the receiver (chainable). */
export const IR_NATIVE_MAP_SET_NUM_FN = "__ir_map_set_num";
