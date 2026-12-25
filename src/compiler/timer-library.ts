// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8917) The timer library, `src/stdlib/timers`, for a program that names one of the timer functions. */
import { TIMERS } from "../stdlib/generated/timers-library.js";
import type { RealmLibrarySupply } from "./realm-library-supply.js";

export const TIMER_LIBRARY: RealmLibrarySupply = {
  library: { name: "timers", globals: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"], members: [] },
  kind: "source",
  text: `${TIMERS}export {};\n`,
};
