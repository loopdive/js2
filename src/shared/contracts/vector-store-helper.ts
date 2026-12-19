// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Name prefix of the ordinary pipeline's vector element store, whose suffix is the vec STRUCT typeIdx. Shared
 * below codegen, which defines the helper (`vec-elem-set.ts`), and the IR, which tells its callee apart by the
 * prefix (`self-hosted-ir.ts`, `backend/linear-integration.ts`).
 */
export const VEC_ELEM_SET_PREFIX = "__vec_elem_set_";
