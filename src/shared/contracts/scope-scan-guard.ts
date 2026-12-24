// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

export const SCOPE_SCAN_GUARD = "js.object.try-scope-scan-guard";
const HINT = "scope-scan-guard:";

const PARAMETERS = 20;
/** The first mask and the second one are integers, every other parameter is a value. */
const INTEGERS: readonly number[] = [9, 16];
export const scopeScanGuardParameters = <T>(value: T, integer: T): T[] =>
  Array.from({ length: PARAMETERS }, (_, index) => (INTEGERS.includes(index) ? integer : value));

/** The source hints identify candidate code. Only live private closure tags
 * authorize skipping any work. The strings are backend metadata, not literals. */
export function scopeScanGuardHint(targets: readonly string[]): string {
  return HINT + JSON.stringify(targets);
}

export function scopeScanGuardTargets(hint: string | undefined): readonly string[] | undefined {
  if (!hint?.startsWith(HINT)) return;
  let targets: unknown;
  try {
    targets = JSON.parse(hint.slice(HINT.length));
  } catch {
    return;
  }
  if (
    Array.isArray(targets) &&
    (targets.length === 3 || targets.length === 5) &&
    targets.every((id) => typeof id === "string")
  )
    return targets;
}
