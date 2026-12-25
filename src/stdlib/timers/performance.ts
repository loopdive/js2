// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9257) The `performance` of the global object: the time since the program's start. */

declare const __js2wasm_agent_time: () => number;

globalThis.performance = {
  now() {
    return __js2wasm_agent_time();
  },
} as never;

export {};
