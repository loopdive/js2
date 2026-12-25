// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9157) What a program asks its environment beyond the time (`host-time.ts`). A closed program has nobody to ask, so
 * its own functions of these names do nothing; what makes a program for a host gives them the host's.
 */
/** The host's numbers for the two streams a program writes to. */
export const STREAM = { output: 1, error: 2 } as const;
export type Stream = (typeof STREAM)[keyof typeof STREAM];

/** `(stream) -> f64`: hands over all text printed so far, on the stream of this number; answers 0. */
export const HOST_FLUSH = "js.object.host-flush";
/** `(status) -> f64`: hands over the printed text and ends the program with this status; answers 0 where nobody ends it. */
export const HOST_EXIT = "js.object.host-exit";
