// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9628) The libraries of the language, and those of the globals that every host has beyond it: to wait and to measure
 * time, (#9339) to turn text into bytes and back (`src/stdlib/encoding`), (#9351) and the classes of the web platform.
 * Each is for a program that names one of its keys; one that uses another is after it.
 */
import { CONSOLE_ASSERT, CONSOLE_TASKS } from "../stdlib/generated/console-library.js";
import { TEXT_DECODER, TEXT_ENCODER } from "../stdlib/generated/encoding-library.js";
import { JOINT_ITERATION } from "../stdlib/generated/iterator-library.js";
import { INTL, INTL_LIBRARY } from "./intl-library.js";
import { librarySupply, type SourceSupply, withUses } from "./realm-library-supply.js";
import { TEMPORAL_LIBRARY } from "./temporal-library.js";
import { MICROTASK_LIBRARY, PERFORMANCE_LIBRARY, TIME_ORIGIN_LIBRARY, TIMER_LIBRARY } from "./timer-libraries.js";
import { WEB_LIBRARY_PARTS } from "./web-library.js";

export const HOST_LIBRARIES: readonly SourceSupply[] = [
  TIMER_LIBRARY,
  MICROTASK_LIBRARY,
  PERFORMANCE_LIBRARY,
  TIME_ORIGIN_LIBRARY,
  librarySupply("text-decoder", TEXT_DECODER, ["TextDecoder"]),
  librarySupply("text-encoder", TEXT_ENCODER, ["TextEncoder"]),
];

/** (#9628) What the language has beyond the realm that the compiler itself writes. */
const LANGUAGE_LIBRARIES: readonly SourceSupply[] = [
  librarySupply("joint-iteration", JOINT_ITERATION, [], {
    members: ["zip", "zipKeyed"],
    holder: "Iterator",
    inner: ["Iterator.zip", "Iterator.zipKeyed"],
  }),
  TEMPORAL_LIBRARY,
];

export const GLOBAL_LIBRARIES: readonly SourceSupply[] = [
  ...LANGUAGE_LIBRARIES,
  ...HOST_LIBRARIES,
  librarySupply("console-tasks", CONSOLE_TASKS, [], {
    members: ["createTask"],
    holder: "console",
    inner: ["console.createTask"],
  }),
  librarySupply("console-assert", CONSOLE_ASSERT, [], {
    members: ["assert"],
    holder: "console",
    inner: ["console.assert"],
  }),
  ...WEB_LIBRARY_PARTS,
];

/** (#9858) The libraries of these names without code, for a program that has it already: none joins that program again. */
export const heldLibraries = (names: readonly string[]): readonly SourceSupply[] =>
  [...GLOBAL_LIBRARIES, INTL_LIBRARY]
    .filter(({ library }) => names.includes(library.name))
    .map(({ library }) => ({ library, kind: "source", text: "export {};\n" }));

const globalsOf = (supplies: readonly SourceSupply[]): ReadonlySet<string> =>
  new Set(supplies.flatMap(({ library }) => library.globals));

/** The globals that js2 has itself and the realm lacks: timers, `TextDecoder`, `URL`, `Temporal`, `Intl` and the like. */
export const LIBRARY_GLOBALS: ReadonlySet<string> = new Set([...globalsOf(GLOBAL_LIBRARIES), INTL]);

/** Those that a program with a page takes from js2 too: its page's functions take only the page's `Headers` or `Blob`. */
export const LIBRARY_GLOBALS_BESIDE_PAGE = globalsOf(HOST_LIBRARIES);

const defersWork = (supply: SourceSupply): boolean =>
  withUses(supply).some((used) => used === TIMER_LIBRARY || used === MICROTASK_LIBRARY);

/** The globals that may leave the host something to run later. */
export const DEFERRING_GLOBALS = globalsOf(GLOBAL_LIBRARIES.filter(defersWork));

/** The source of a program that may leave its host something to run later names one of these. */
export const RUNS_LATER = new RegExp(`\\b(?:${[...DEFERRING_GLOBALS, "waitAsync"].join("|")})\\b`);
