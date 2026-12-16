// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The import namespace a compiled module links dynamic code (`eval`, `new Function`) through, and the functions the
 * native runtime-eval provider exports into it (#2928/#2527). The selector's boundary plan, the runtime's `deny`
 * stubs (#7865) and the scripts' provider instantiation all speak this one ABI.
 */
export const RUNTIME_EVAL_IMPORT_MODULE = "js2wasm:runtime-eval";

export const RUNTIME_EVAL_ABI_NAMES = [
  "__runtime_new_function",
  "__runtime_indirect_eval",
  "__runtime_direct_eval",
  "__runtime_script_eval",
  "__runtime_apply_interpreted",
] as const;

export type RuntimeEvalNamespace = Record<(typeof RUNTIME_EVAL_ABI_NAMES)[number], Function>;
