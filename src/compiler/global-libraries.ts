// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The libraries of the globals that every host has beyond the language: to wait and to measure time, (#9339) to turn
 * text into bytes and back (`src/stdlib/encoding`), (#9351) and the classes of the web platform.
 * Each is for a program that names one of its keys; one that uses another is after it.
 */
import { TEXT_DECODER, TEXT_ENCODER } from "../stdlib/generated/encoding-library.js";
import { librarySupply, type RealmLibrarySupply, withUses } from "./realm-library-supply.js";
import { MICROTASK_LIBRARY, PERFORMANCE_LIBRARY, TIME_ORIGIN_LIBRARY, TIMER_LIBRARY } from "./timer-libraries.js";
import { WEB_LIBRARY_PARTS } from "./web-library.js";

export const GLOBAL_LIBRARIES: readonly RealmLibrarySupply[] = [
  TIMER_LIBRARY,
  MICROTASK_LIBRARY,
  PERFORMANCE_LIBRARY,
  TIME_ORIGIN_LIBRARY,
  librarySupply("text-decoder", TEXT_DECODER, ["TextDecoder"]),
  librarySupply("text-encoder", TEXT_ENCODER, ["TextEncoder"]),
  ...WEB_LIBRARY_PARTS,
];

const defersWork = (supply: RealmLibrarySupply): boolean =>
  withUses(supply).some((used) => used === TIMER_LIBRARY || used === MICROTASK_LIBRARY);

/** The source of a program that may leave its host something to run later names one of these. */
export const RUNS_LATER = new RegExp(
  `\\b(?:${[...GLOBAL_LIBRARIES.filter(defersWork).flatMap(({ library }) => library.globals), "waitAsync"].join("|")})\\b`,
);
