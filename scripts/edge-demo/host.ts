// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What stands around a module on the page /demos/edge/: its values, its clock and its timers. */
import { splitValueBridge } from "../../src/runtime/value-bridge.ts";
import { createWakeHost } from "../../src/runtime/wake-host.ts";

/** The functions of the program in `bytes`. `onWake` runs after each of its timers. */
export async function startModule(bytes: BufferSource, onWake: () => void = () => {}) {
  const wakeAfter = createWakeHost({
    exports: () => instance.exports as Record<string, Function>,
    afterCall: onWake,
    toHostError: (error) => error,
  });
  const { instance } = await WebAssembly.instantiate(bytes, {
    env: { __date_now: Date.now, __monotonic_now: () => performance.now(), __wake_after: wakeAfter },
  });
  return splitValueBridge(instance.exports, true).wrapped;
}
