// The services a module on the IR path asks of its embedder (src/shared/contracts/host-time.ts, page-abi.ts), as a suite
// answers them: Node's clocks, a page without a document, and timers the suite waits for between the module's calls.
import { performance } from "node:perf_hooks";

import { PageHost } from "../../src/runtime/page-host.ts";
import { EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK, EMBEDDER_WAKE } from "../../src/shared/contracts/host-time.ts";
import { EMBEDDER_PAGE } from "../../src/shared/contracts/page-abi.ts";
import { RESUME } from "../../src/shared/contracts/value-bridge-abi.ts";

const SERVICES = [EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK, EMBEDDER_WAKE, EMBEDDER_PAGE];

/** Whether an import is one of these services, which every embedder provides. */
export const isEmbedderService = ({ module, name }) =>
  SERVICES.some((service) => service.module === module && service.name === name);

/** When the timers of a module are due, by its exports. */
const alarms = new WeakMap();

/** An instance of `module` that uses these services; without them it is an instance with no imports. */
export async function instantiateWithServices(module) {
  const alarm = { due: Infinity };
  let instance;
  const page = new PageHost({ root: undefined, exports: () => instance?.exports, afterCall() {} });
  const env = {
    [EMBEDDER_CLOCK.name]: () => Date.now(),
    [EMBEDDER_MONOTONIC_CLOCK.name]: () => performance.now(),
    [EMBEDDER_WAKE.name]: (ms) => void (alarm.due = performance.now() + ms),
    [EMBEDDER_PAGE.name]: page.exchange,
  };
  instance = await WebAssembly.instantiate(module, { env });
  alarms.set(instance.exports, alarm);
  return instance;
}

/** Waits for the module's next timer and runs what is due; `false` when there is none before `deadline`. */
export function runNextTimer(exports, deadline) {
  const alarm = alarms.get(exports);
  if (alarm.due > deadline) return false;
  const rest = alarm.due - performance.now();
  if (rest > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, rest);
  alarm.due = Infinity;
  exports[RESUME]();
  return true;
}
