// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#4365) The private entries to the agent of a program, names no program binds. `time` and `nextTimeout` are for
 * js2's own libraries (`src/stdlib/timers`, `scripts/node-lib/runtime`), the others for the Test262 host's agents (`tests/test262-agent-runtime.js`). That host runs every
 * agent of a program in its one realm, as generators, so their waits are the realm's waiter list and time is its clock
 * (`dynamic-agent-waiters.ts`). (#9225) A program that names `cannotBlock` is an agent whose [[CanBlock]] is false, the
 * test262 flag `CanBlockIsFalse`. (#10122) One that names a shared buffer's bytes, or takes them by their name, has these in a
 * memory with other programs, one on each thread (`dynamic-shared-memory.ts`). (#10123) `askThreads` is the way to the host
 * that starts and ends them (`thread-host.ts`).
 */
export const AGENT_ENTRIES = Object.freeze({
  clock: "__js2wasm_agent_clock",
  woken: "__js2wasm_agent_woken",
  scheduler: "__js2wasm_agent_scheduler",
  cannotBlock: "__js2wasm_agent_cannot_block",
  sharedBufferName: "__js2wasm_shared_buffer_name",
  sharedBufferNamed: "__js2wasm_shared_buffer_named",
  askThreads: "__js2wasm_ask_threads",
  time: "__js2wasm_agent_time",
  nextTimeout: "__js2wasm_agent_next_timeout",
} as const);
