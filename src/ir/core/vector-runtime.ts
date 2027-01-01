// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { isAnyInstance } from "./sealed-header.js";
import { asVal, type IrType } from "./types.js";
import type { ValType } from "../../wasm/model/instructions.js";
import type { BufferElementLayout } from "./number-buffers.js";

export const IR_VEC_ELEM_SET_PREFIX = "__ir_vec_elem_set_";
export const IR_VEC_NEW_SIZED_PREFIX = "__ir_vec_new_sized_";
export const IR_TYPED_ARRAY_NEW_PREFIX = "__ir_typed_array_new_";
/** Dedicated sparse `new Array(n)` allocator; never aliases generic vec allocation. */
export const IR_HOLEY_ARRAY_NEW = "__ir_holey_array_new";
/** Dedicated grow-and-store provider for the branded sparse carrier. */
export const IR_HOLEY_ARRAY_ELEM_SET = "__ir_holey_array_elem_set";

/** (#10837) `instance`: a reference to a sealed instance, or null. */
export type IrVectorRuntimeElementKind = "f64" | "i32" | "externref" | "instance";

/** Return what the helpers of the runtime know the elements of `type` as. */
export function irVectorRuntimeElementKind(type: IrType): IrVectorRuntimeElementKind | null {
  if (isAnyInstance(type)) return "instance";
  const value = asVal(type);
  return value?.kind === "f64" || value?.kind === "i32" || value?.kind === "externref" ? value.kind : null;
}

function requireRuntimeElementKind(type: IrType, operation: string): IrVectorRuntimeElementKind {
  const kind = irVectorRuntimeElementKind(type);
  if (!kind) throw new Error(`${operation} does not support IR vector element type '${type.kind}'`);
  return kind;
}

/** Backend-neutral grow-and-store provider identity. */
export function irVecElemSetSymbol(elementType: IrType): string {
  return `${IR_VEC_ELEM_SET_PREFIX}${requireRuntimeElementKind(elementType, "vector element store")}`;
}

/** (#8537) What a helper does with a vector's elements. */
export type IrVectorOperation = "append" | "slice" | "fill" | "reverse";

export function irVecOperationSymbol(operation: IrVectorOperation, elementType: IrType): string {
  return `__ir_vec_${operation}_${requireRuntimeElementKind(elementType, `vector ${operation}`)}`;
}

/** (#10959) Allocates a vector that has the same element at every place. */
export const irVecNewFilledSymbol = (elementType: IrType): string =>
  `__ir_vec_new_filled_${requireRuntimeElementKind(elementType, "filled vector allocation")}`;

/** Backend-neutral sized-vector provider identity. */
export function irVecNewSizedSymbol(elementType: IrType): string {
  return `${IR_VEC_NEW_SIZED_PREFIX}${requireRuntimeElementKind(elementType, "sized vector allocation")}`;
}

/** (#9091) Allocates the zeros of a typed array that is a vector, whose elements lie in memory as `storage`. */
export function irTypedArrayNewSymbol(storage: BufferElementLayout["storage"]): string {
  return `${IR_TYPED_ARRAY_NEW_PREFIX}${storage}`;
}
