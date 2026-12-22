// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The verdict of one of Node's test files, from what was observed of its compile and run. Pure. */
import type { Loss } from "../ir-census/pool.mts";

export const STATUSES = ["pass", "fail", "compile-refusal", "timeout", "out-of-scope"] as const;
export type Status = (typeof STATUSES)[number];

export interface Observation {
  /** Modules js2 does not provide that every load of the program needs, in evaluation order. */
  readonly missingModules: readonly string[];
  /** Modules js2 does not provide that only code that may not run needs. */
  readonly conditionalModules: readonly string[];
  /** The compiler's own first refusal or crash; absent when it emitted a binary. */
  readonly refusal?: string;
  /** What the program threw or trapped with; absent when it returned. */
  readonly thrown?: string;
  /** What a finished program could still have failed at, unseen. */
  readonly unverified: readonly string[];
}

export interface Verdict {
  readonly status: Status;
  /** The first refusal or error; absent on a pass. */
  readonly reason?: string;
}

export function verdictOf(observation: Observation): Verdict {
  const { missingModules, conditionalModules, refusal, thrown, unverified } = observation;
  // A missing module refuses the file even where its `require` may not run: the program could catch the abort.
  const [missing] = [...missingModules, ...conditionalModules];
  if (missing !== undefined) return { status: "compile-refusal", reason: `module not provided: ${missing}` };
  if (refusal !== undefined) return { status: "compile-refusal", reason: refusal };
  if (thrown !== undefined) return { status: "fail", reason: thrown };
  if (unverified.length > 0) return { status: "fail", reason: `finished, but unverified: ${unverified[0]}` };
  return { status: "pass" };
}

/** A file whose child process gave no answer: a dead one is a compiler that ran out of memory or crashed. */
export function lostVerdict(loss: Loss): Verdict {
  return loss === "timeout"
    ? { status: "timeout", reason: "per-file time limit" }
    : { status: "compile-refusal", reason: "child process died (memory limit or crash)" };
}
