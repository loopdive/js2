// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What the command asks of the hook that it loads into a compile (`hook.mts`), and what the hook answers. The
// two run in two processes, and this is what they share: the command does not load the compiler for it.
import type { CensusRow } from "./census.mts";
import type { RunCheck, RunOptions } from "./run-check.mts";
import type { Times } from "./times.mts";
import type { FactsCheck } from "./todays-facts.mts";

/** The variable with what is asked of the hook, as JSON. */
export const ASKED = "VALUE_CENSUS";

export interface Asked {
  /** The file for what the hook observes. */
  readonly out: string;
  /** With it, the program is also run in Node, and its census has what the run says of the answers. */
  readonly run?: RunOptions;
  /** Whether the file also gets where the command spent its time. */
  readonly times: boolean;
}

export interface CheckedCensus {
  readonly rows: readonly CensusRow[];
  readonly run?: RunCheck;
  readonly facts: FactsCheck;
}

export interface Observed {
  /** How many programs the command handed to a backend. The last one is the program: one before it is a library that it was built on. */
  readonly compiles: number;
  /** Of the program; undefined where its compile got no facts of its objects. */
  readonly census?: CheckedCensus;
  readonly times?: Times;
}
