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

/** The instance `instantiate` makes of a module that may import these services. */
export async function instantiateWithServices(instantiate) {
  const alarm = { due: Infinity };
  let instance;
  const page = new PageHost({ root: undefined, exports: () => instance?.exports, afterCall() {} });
  const env = {
    [EMBEDDER_CLOCK.name]: () => Date.now(),
    [EMBEDDER_MONOTONIC_CLOCK.name]: () => performance.now(),
    [EMBEDDER_WAKE.name]: (ms) => void (alarm.due = performance.now() + ms),
    [EMBEDDER_PAGE.name]: page.exchange,
  };
  instance = await instantiate({ env });
  alarms.set(instance.exports, alarm);
  return instance;
}

/** Waits for the module's next timer and runs what is due, if that is before `deadline`: "ran", "late" or "none". */
export function runNextTimer(exports, deadline) {
  const alarm = alarms.get(exports);
  if (alarm.due === Infinity) return "none";
  if (alarm.due > deadline) return "late";
  const rest = alarm.due - performance.now();
  if (rest > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, rest);
  // A timer that throws does not keep the others from running (`wake-host.ts`).
  alarm.due = 0;
  exports[RESUME]();
  if (alarm.due === 0) alarm.due = Infinity;
  return "ran";
}
