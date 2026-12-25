// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8917) The timer library, `src/stdlib/timers`, for a program that names one of the timer functions. */
import { TIMERS } from "../stdlib/generated/timers-library.js";
import type { RealmLibrarySupply } from "./realm-library-supply.js";

const FUNCTIONS = ["setTimeout", "setInterval", "clearTimeout", "clearInterval"];

export const TIMER_LIBRARY: RealmLibrarySupply = {
  library: { name: "timers", globals: FUNCTIONS, members: [] },
  kind: "source",
  text: `${TIMERS}export {};\n`,
  freeze: `for (const made of [Timeout, ${FUNCTIONS.map((name) => `globalThis.${name}`).join(", ")}]) {
  if (made.prototype) Object.freeze(made.prototype);
  Object.freeze(made);
}
for (const name of Object.getOwnPropertyNames(Timeout.prototype)) Object.freeze(Timeout.prototype[name]);
`,
};
