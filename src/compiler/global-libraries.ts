// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The libraries of the globals that every host has beyond the language: (#8917, #9257) to wait and to measure time
 * (`src/stdlib/timers`), (#9339) to turn text into bytes and back (`src/stdlib/encoding`).
 * Each is for a program that names one of its keys, a later one may use an earlier one.
 */
import { TEXT_DECODER, TEXT_ENCODER } from "../stdlib/generated/encoding-library.js";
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

export const GLOBAL_LIBRARIES: readonly RealmLibrarySupply[] = [
  supply("timers", TIMERS, TIMER_GLOBALS),
  supply("microtasks", MICROTASKS, ["queueMicrotask"]),
  supply("performance", PERFORMANCE, ["performance"]),
  supply("time-origin", TIME_ORIGIN, [], ["timeOrigin"]),
  supply("text-decoder", TEXT_DECODER, ["TextDecoder"]),
  supply("text-encoder", TEXT_ENCODER, ["TextEncoder"]),
];

/** The globals of the page or of Node that js2 has itself: timers, `TextDecoder` and the like. */
export const LIBRARY_GLOBALS: ReadonlySet<string> = new Set(GLOBAL_LIBRARIES.flatMap(({ library }) => library.globals));
