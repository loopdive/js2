// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// `AsyncHooks::Fields` and `AsyncHooks::UidFields`; how a kind of resource is numbered (`Providers`) no js2 program sees.
const FIELDS =
  "kInit kBefore kAfter kDestroy kPromiseResolve kTotals kCheck kStackLength kUsesExecutionAsyncResource".split(" ");
const UID_FIELDS = "kExecutionAsyncId kTriggerAsyncId kAsyncIdCounter kDefaultTriggerAsyncId".split(" ");
const constants = Object.fromEntries(
  [...FIELDS.entries(), ...UID_FIELDS.entries()].map(([index, name]) => [name, index]),
);
const async_hook_fields = new Uint32Array(FIELDS.length);
async_hook_fields[constants.kCheck] = 1;
const async_id_fields = new Float64Array(UID_FIELDS.length);
// The program itself is the resource 1.
async_id_fields[constants.kExecutionAsyncId] = 1;
async_id_fields[constants.kAsyncIdCounter] = 1;
async_id_fields[constants.kDefaultTriggerAsyncId] = -1;

const binding = module.exports;
let destroyIds = [];
function flushDestroyed() {
  const ready = destroyIds;
  destroyIds = [];
  const { destroy } = requireBuiltin("internal/async_hooks").nativeHooks;
  for (const id of ready) destroy(id);
}

Object.assign(binding, {
  constants,
  async_hook_fields,
  async_id_fields,
  /** Two ids for each resource that is running inside another. */
  async_ids_stack: new Float64Array(32),
  execution_async_resources: [],
  Providers: { __proto__: null, NONE: 0 },
  /** Node's file pushes by itself while `async_ids_stack` has room. */
  pushAsyncContext(asyncId, triggerAsyncId) {
    const at = async_hook_fields[constants.kStackLength]++ * 2;
    const grown = new Float64Array(at * 2);
    grown.set(binding.async_ids_stack);
    grown.set([async_id_fields[constants.kExecutionAsyncId], async_id_fields[constants.kTriggerAsyncId]], at);
    binding.async_ids_stack = grown;
    async_id_fields[constants.kExecutionAsyncId] = asyncId;
    async_id_fields[constants.kTriggerAsyncId] = triggerAsyncId;
  },
  clearAsyncIdStack() {
    async_id_fields[constants.kExecutionAsyncId] = 0;
    async_id_fields[constants.kTriggerAsyncId] = 0;
    async_hook_fields[constants.kStackLength] = 0;
    binding.execution_async_resources.length = 0;
  },
  executionAsyncResource: (index) => binding.execution_async_resources[index],
  setPromiseHooks(init, before, after, settled) {
    requireBuiltin.library.internalBinding("async_wrap/hooks").set(init, before, after, settled);
  },
  // Timers and ticks already run through Node's JS hooks. Handle callbacks enter from the system.
  setCallbackTrampoline(trampoline) {
    requireBuiltin.library.callbackTrampoline = trampoline;
  },
  queueDestroyAsyncId(id) {
    if (destroyIds.push(id) === 1) requireBuiltin.library.internalBinding("timers").completeForSystem(flushDestroyed);
  },
  /** Called when the object is collected, which a js2 program never learns. */
  registerDestroyHook() {},
});
// `popAsyncContext` ends a program whose ids are corrupt.
absent(binding, ["popAsyncContext", "setupHooks"]);
