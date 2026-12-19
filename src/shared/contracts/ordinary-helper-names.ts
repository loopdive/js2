// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Names of ordinary-pipeline helper functions the front end emits calls to (`from-ast.ts`, `fmod-selection.ts`,
 * `self-hosted-ir.ts`) and codegen fills (`dyn-ops.ts`, `ir-native-map.ts`, `fmod.ts`, `vec-elem-set.ts`).
 *
 * A leaf of its own, as `dynamic-operator-helpers.ts` is: a clean IR module imports nothing from codegen, so a name
 * both sides read lives below both.
 */
export const IR_DYN_METHOD_CALL_0_FN = "__ir_dyn_method_call_0";
export const IR_DYN_METHOD_CALL_1_FN = "__ir_dyn_method_call_1";
export const IR_DYN_STRING_REPLACE_FN = "__ir_dyn_string_replace";

/** Allocate the native `$Map` backing an IR-owned module binding. */
export const IR_NATIVE_MAP_NEW_FN = "__ir_map_new";
/** `map.get(numberKey)` with the IR's externref result ABI. */
export const IR_NATIVE_MAP_GET_NUM_FN = "__ir_map_get_num";
/** `map.set(numberKey, numberValue)`, returning the receiver (chainable). */
export const IR_NATIVE_MAP_SET_NUM_FN = "__ir_map_set_num";

/** Reserved name for the f64 remainder helper. */
export const FMOD_FN = "__fmod";
/** Large-static-divisor variant that checks `|a| < |b|` before integer guards. */
export const FMOD_EARLY_MAGNITUDE_FN = "__fmod_early_magnitude";

/** Reserved name prefix of the vector element store; the suffix is the vec STRUCT typeIdx. */
export const VEC_ELEM_SET_PREFIX = "__vec_elem_set_";
