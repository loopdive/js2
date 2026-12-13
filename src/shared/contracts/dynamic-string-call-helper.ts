// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7934) The front end's `String(v)` of a dynamic value on the Prepared lane (`from-ast.ts`), expanded by the
 * Prepared legalization (`dynamic-wrapper-constructors.ts`). §22.1.1.1 is ToString except for a Symbol, which it
 * describes instead of throwing, so the call cannot share `dyn.to_string` with the implicit conversions.
 */
export const IR_DYN_STRING_CALL = "__ir_dyn_string_call";
