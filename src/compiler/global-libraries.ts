// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The libraries of the globals that every host has beyond the language: to wait and to measure time, (#9339) to turn
 * text into bytes and back (`src/stdlib/encoding`), (#9351) and the classes of the web platform. And `Temporal`, which the
 * realm itself lacks.
 * Each is for a program that names one of its keys; one that uses another is after it.
 */
import { TEXT_DECODER, TEXT_ENCODER } from "../stdlib/generated/encoding-library.js";
import { INTL } from "./intl-library.js";
import { librarySupply, type SourceSupply, withUses } from "./realm-library-supply.js";
import { TEMPORAL_LIBRARY } from "./temporal-library.js";
import { MICROTASK_LIBRARY, PERFORMANCE_LIBRARY, TIME_ORIGIN_LIBRARY, TIMER_LIBRARY } from "./timer-libraries.js";
import { WEB_LIBRARY_PARTS } from "./web-library.js";

const HOST_LIBRARIES: readonly SourceSupply[] = [
  TIMER_LIBRARY,
  MICROTASK_LIBRARY,
  PERFORMANCE_LIBRARY,
  TIME_ORIGIN_LIBRARY,
  librarySupply("text-decoder", TEXT_DECODER, ["TextDecoder"]),
  librarySupply("text-encoder", TEXT_ENCODER, ["TextEncoder"]),
];

export const GLOBAL_LIBRARIES: readonly SourceSupply[] = [...HOST_LIBRARIES, ...WEB_LIBRARY_PARTS, TEMPORAL_LIBRARY];

const globalsOf = (supplies: readonly SourceSupply[]): ReadonlySet<string> =>
  new Set(supplies.flatMap(({ library }) => library.globals));

/** The globals that js2 has itself and the realm lacks: timers, `TextDecoder`, `URL`, `Temporal`, `Intl` and the like. */
export const LIBRARY_GLOBALS: ReadonlySet<string> = new Set([...globalsOf(GLOBAL_LIBRARIES), INTL]);

/** Those that a program with a page takes from js2 too: its page's functions take only the page's `Headers` or `Blob`. */
export const LIBRARY_GLOBALS_BESIDE_PAGE = globalsOf(HOST_LIBRARIES);

const defersWork = (supply: SourceSupply): boolean =>
  withUses(supply).some((used) => used === TIMER_LIBRARY || used === MICROTASK_LIBRARY);

/** The source of a program that may leave its host something to run later names one of these. */
export const RUNS_LATER = new RegExp(
  `\\b(?:${[...GLOBAL_LIBRARIES.filter(defersWork).flatMap(({ library }) => library.globals), "waitAsync"].join("|")})\\b`,
);
