// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8917, #9257) The libraries of `src/stdlib/timers`: what the global object of a host has to wait and to measure time.
 * Each is for a program that names one of its keys, a later one may use an earlier one.
 */
import { MICROTASKS, PERFORMANCE, TIME_ORIGIN, TIMERS } from "../stdlib/generated/timers-library.js";
import type { RealmLibrarySupply } from "./realm-library-supply.js";

const supply = (name: string, text: string, globals: string[], members: string[] = []): RealmLibrarySupply => ({
  library: { name, globals, members },
  kind: "source",
  text: `${text}export {};\n`,
});

const TIMER_GLOBALS = ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "setImmediate", "clearImmediate"];

/** The source of a program that may leave its host something to run later names one of these. */
export const RUNS_LATER = new RegExp(`\\b(?:${[...TIMER_GLOBALS, "queueMicrotask", "waitAsync"].join("|")})\\b`);

export const TIME_LIBRARIES: readonly RealmLibrarySupply[] = [
  supply("timers", TIMERS, TIMER_GLOBALS),
  supply("microtasks", MICROTASKS, ["queueMicrotask"]),
  supply("performance", PERFORMANCE, ["performance"]),
  supply("time-origin", TIME_ORIGIN, [], ["timeOrigin"]),
];
