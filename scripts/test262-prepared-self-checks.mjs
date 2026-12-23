// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8657) The Test262 workers compile with the Prepared self-checks off (src/shared/contracts/prepared-validation.ts).
// A fixed sample of the files runs with every check on, so that a planner error only they see cannot pass the queue.
import { createHash } from "node:crypto";

/** One file in this many. A compile with the checks on takes about 7.5 times as long. */
export const PREPARED_SELF_CHECK_ONE_IN = 400;

/** The ceiling of a compile with the checks on; one that reaches it is repeated without them. */
export const PREPARED_SELF_CHECK_TIMEOUT_MS = 60_000;

/** By a hash of the path, so that a failure reproduces on the same file in every run and shard layout. */
export function runsPreparedSelfChecks(relPath) {
  return createHash("sha256").update(relPath).digest().readUInt32BE(0) % PREPARED_SELF_CHECK_ONE_IN === 0;
}

/**
 * Run one worker job for `relPath`. `run(selfChecks, timeoutMs)` starts it. The checks cost time, not verdicts: a
 * sampled file too slow for them gets its verdict from a compile without them, and the log names it.
 */
export async function runWithPreparedSelfCheckSample(relPath, timeoutMs, run) {
  if (!runsPreparedSelfChecks(relPath)) return run(false, timeoutMs);
  const checked = await run(true, Math.max(timeoutMs, PREPARED_SELF_CHECK_TIMEOUT_MS));
  if (checked.status === "compile_timeout") {
    console.warn(`[test262] ${relPath}: too slow with the Prepared self-checks on, repeated without them (#8657)`);
    return run(false, timeoutMs);
  }
  // In place: the pool keeps the compiler-path evidence by the identity of this object.
  if (checked.error) checked.error += " [the Prepared self-checks were on for this file, #8657]";
  return checked;
}
