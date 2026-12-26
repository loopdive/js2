// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8917, #9257) The libraries to wait and to measure time (`src/stdlib/timers`). */
import { MICROTASKS, PERFORMANCE, TIME_ORIGIN, TIMERS } from "../stdlib/generated/timers-library.js";
import { librarySupply } from "./realm-library-supply.js";

export const TIMER_LIBRARY = librarySupply(
  "timers",
  TIMERS,
  ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "setImmediate", "clearImmediate"],
  { inner: ["Timeout"] },
);
export const MICROTASK_LIBRARY = librarySupply("microtasks", MICROTASKS, ["queueMicrotask"]);
export const PERFORMANCE_LIBRARY = librarySupply("performance", PERFORMANCE, ["performance"]);
export const TIME_ORIGIN_LIBRARY = librarySupply("time-origin", TIME_ORIGIN, [], {
  members: ["timeOrigin"],
  uses: [PERFORMANCE_LIBRARY],
});
