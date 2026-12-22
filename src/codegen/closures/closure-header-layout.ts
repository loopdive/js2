// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { Instr } from "../../wasm/model/instructions.js";
import { closureBagInitInstr as closureBagInit } from "../../runtime/wasmgc/values/closure-layouts.js";
import { neutralToGc } from "../../wasm/physical/neutral-to-gc.js";

/** The runtime's operand for an empty `$bag`, for a GC body. */
export const closureBagInitInstr = (): Instr => neutralToGc([closureBagInit()])[0]!;

// Compatibility facade; canonical layout, documentation and predicates live below.
export {
  CLOSURE_FUNC_FIELD_IDX,
  CLOSURE_ARITY_FIELD_IDX,
  CLOSURE_BAG_FIELD_IDX,
  CLOSURE_CAPTURE_FIELD_BASE,
  INSTANCE_BAG_FIELD,
  closureArityField,
  closureBagField,
  hasClosureHeaderPrefix,
  isCanonicalClosureHeader,
  closureSubtypeFieldCount,
} from "../../runtime/wasmgc/values/closure-layouts.js";
