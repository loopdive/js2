// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

export const SCOPE_SCAN_GUARD = "js.object.try-scope-scan-guard";
const HINT = "scope-scan-guard:";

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
