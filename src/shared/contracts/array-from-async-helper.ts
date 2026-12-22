// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8415) `IR_DYN_ARRAY_FROM_ASYNC(C, items, mapfn, thisArg)` is the coroutine Array.fromAsync starts
 * (`ir/async/array-from-async.ts`). The others are the steps of Array.from its frame runs between its awaits, expanded by
 * the Prepared legalization (`dynamic-array-from-async.ts`), each documented there.
 */
export const IR_DYN_ARRAY_FROM_ASYNC = "__ir_dyn_array_from_async";
export const IR_DYN_ARRAY_FROM_MAPS = "__ir_dyn_array_from_maps";
export const IR_DYN_ARRAY_FROM_CREATE = "__ir_dyn_array_from_create";
export const IR_DYN_ARRAY_FROM_GET = "__ir_dyn_array_from_get";
export const IR_DYN_ARRAY_FROM_DEFINE = "__ir_dyn_array_from_define";
export const IR_DYN_ARRAY_FROM_SET_LENGTH = "__ir_dyn_array_from_set_length";
