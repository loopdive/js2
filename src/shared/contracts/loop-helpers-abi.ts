// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9566) How a host lends a program more threads. A program with long loops that several threads may run carries a second
 * module in the custom section `HELPERS_SECTION`, and exports its memory as `HELPERS_MEMORY`. Each thread instantiates
 * the second module with that memory and calls its `HELP` until that answers 0. A program that nobody helps runs these
 * loops alone.
 */
export const HELPERS_SECTION = "js2:loop-helpers";
export const HELPERS_MEMORY = "js2:loop-helpers-memory";
/** The second module imports the memory as `HELPERS_IMPORT.memory`. */
export const HELPERS_IMPORT = "js2";
export const HELP = "help";

/** Where the memory says, each as an `i32`, how many threads help and how many the host wants. The host adds to both. */
export const HELPERS_PRESENT = 128;
export const HELPERS_WANTED = 132;
/** Another `i32`. Threads that find nothing to do sleep until it changes. */
export const LOOP_NUMBER = 68;
