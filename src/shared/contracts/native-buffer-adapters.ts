// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7274) Symbolic native ArrayBuffer / DataView adapter ABI, shared by the IR
 * producer (`ir/arrays/native-buffer-lowering.ts`) and the backend provider
 * (`codegen/buffers/ir-native-buffer.ts`).
 */

/** `(f64 length) -> externref`: a fixed buffer. */
export const IR_NATIVE_AB_NEW_FN = "__ir_ab_new";
/** `(f64 length, f64 maxByteLength) -> externref`: a resizable buffer. */
export const IR_NATIVE_AB_NEW_RESIZABLE_FN = "__ir_ab_new_resizable";
/** `(externref buffer, f64 byteOffset, externref byteLength) -> externref`; an omitted length is `undefined`. */
export const IR_NATIVE_DV_NEW_FN = "__ir_dv_new";
