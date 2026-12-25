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

/** (#9343) The object a for-in walks: a string's String object, any other value itself. */
export const PREPARED_FOR_IN_OBJECT = "__ir_for_in_object";

/** Object Environment Record HasBinding, including the live @@unscopables check. */
export const PREPARED_WITH_BINDING = "__ir_with_binding";
