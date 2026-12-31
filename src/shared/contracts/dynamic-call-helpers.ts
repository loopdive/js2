// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The front end's function-value carrier helpers (`function-object-lowering.ts`): box a packed callable into the
 * dynamic value, read the externref back, and project a call argument. Shared below codegen, which fills their
 * ordinary-pipeline bodies (`dyn-ops.ts`), and the IR, which emits them and (#7354 Fa) on the Prepared path
 * expresses them over the externref carrier (`dynamic-value-legalization.ts`).
 */
export const IR_DYN_CALL_BOX_FN = "__ir_dyn_call_box";
export const IR_DYN_CALL_VALUE_FN = "__ir_dyn_call_value";
export const IR_DYN_CALL_ARGUMENT_FN = "__ir_dyn_call_argument";

/**
 * The ordinary pipeline's call of a method read off a dynamic receiver with no or one argument, and its
 * `receiver.replace(pattern, replacement)`: emitted by `from-ast.ts`, filled by codegen (`dyn-ops.ts`).
 */
export const IR_DYN_METHOD_CALL_0_FN = "__ir_dyn_method_call_0";
export const IR_DYN_METHOD_CALL_1_FN = "__ir_dyn_method_call_1";
export const IR_DYN_STRING_REPLACE_FN = "__ir_dyn_string_replace";

/** TypeError text shared by a bare dynamic source call and the invocation dispatcher. */
export const NOT_A_FUNCTION = "called value is not a function";
