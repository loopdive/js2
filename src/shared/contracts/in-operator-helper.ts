// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7304) The runtime helper behind the IR's `in`, shared below codegen, which
 * registers and fills it (`object-proto-name-in.ts`), and the IR, which calls
 * it (`native-in.ts`).
 */
export const IN_HAS_PROPERTY = "__extern_has_in_ir";

/** Expanded by Prepared realm legalization before runtime planning. */
export const IR_DYNAMIC_IN = "__ir_dynamic_in";

/** ToObject of a with receiver rejects a nullish value before the body runs. */
export const PREPARED_WITH_OBJECT = "__ir_with_object";

/** Object Environment Record HasBinding, including the live @@unscopables check. */
export const PREPARED_WITH_BINDING = "__ir_with_binding";
