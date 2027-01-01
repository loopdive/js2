// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The verdict of one of Node's test files, from what was observed of its compile and run. Pure. */
import type { Loss } from "../../ir-census/pool.mts";

export const STATUSES = ["pass", "fail", "compile-refusal", "timeout", "out-of-scope", "platform-skip"] as const;
export type Status = (typeof STATUSES)[number];

/** What a measurement is doing, once it has read the program. */
export type Phase = "compile" | "run";

export interface Observation {
  /** Modules js2 does not provide that every load of the program needs, in evaluation order. */
  readonly missingModules: readonly string[];
  /** Modules js2 does not provide that only code that may not run needs; none for a script, which tells of it at its end. */
  readonly conditionalModules: readonly string[];
  /** The compiler's own first refusal or crash; absent when it emitted a binary. */
  readonly refusal?: string;
  /** What the program threw or trapped with; absent when it returned. */
  readonly thrown?: string;
  /** Why the test did not run to the end it has in Node. */
  readonly ending?: string;
  /** The TAP plan printed by common.skip in an otherwise completed script. */
  readonly skipped?: string;
  /** What a finished program could still have failed at, unseen. */
  readonly unverified: readonly string[];
}

export interface Verdict {
  readonly status: Status;
  /** The first refusal or error; absent on a pass. */
  readonly reason?: string;
}

// Both are exact TAP plans from common.skip under !common.isWindows in the
// pinned Node suite. The guest reports Linux, regardless of the build host.
const WINDOWS_ONLY = new Set(["1..0 # Skipped: Windows only", "1..0 # Skipped: this test is Windows-specific."]);

export function verdictOf(observation: Observation): Verdict {
  const { missingModules, conditionalModules, refusal, thrown, ending, unverified } = observation;
  // A missing module refuses the file even where its `require` may not run: the program could catch the abort.
  const [missing] = [...missingModules, ...conditionalModules];
  if (missing !== undefined) return { status: "compile-refusal", reason: `module not provided: ${missing}` };
  if (refusal !== undefined) return { status: "compile-refusal", reason: refusal };
  const failure = thrown ?? ending;
  if (failure !== undefined) return { status: "fail", reason: failure };
  const reason = observation.skipped;
  if (reason !== undefined) return { status: WINDOWS_ONLY.has(reason) ? "platform-skip" : "fail", reason };
  if (unverified.length > 0) return { status: "fail", reason: `finished, but unverified: ${unverified[0]}` };
  return { status: "pass" };
}

/** Signals sent from outside: a user, or a system short of memory. A crash or V8's own memory limit ends in another. */
const OUTSIDE_SIGNALS = new Set(["SIGKILL", "SIGTERM", "SIGINT", "SIGHUP"]);

/** The status of a file the runner itself failed on. It is no verdict: the file counts as unmeasured, and a resumed run retries it. */
type Unmeasured = { readonly status: "unmeasured"; readonly reason: string };

/** A file whose child process gave no answer, by the phase it was lost in. */
export function lostVerdict({ kind, phase, signal }: Loss): Verdict | Unmeasured {
  if (phase === undefined) return { status: "unmeasured", reason: `the runner was lost before the compile (${kind})` };
  if (kind === "timeout") return { status: "timeout", reason: `per-file time limit, during the ${phase}` };
  if (signal && OUTSIDE_SIGNALS.has(signal)) return { status: "unmeasured", reason: `the process was sent ${signal}` };
  return {
    status: phase === "compile" ? "compile-refusal" : "fail",
    reason: `the process died during the ${phase} (${signal ?? "exit"}): memory limit or crash`,
  };
}

/** Whether `row` has one of the verdicts. */
export const isMeasured = (row: { readonly status: string }): boolean =>
  (STATUSES as readonly string[]).includes(row.status);
