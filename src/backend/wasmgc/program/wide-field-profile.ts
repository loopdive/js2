// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { FIXED } from "./wide-record-layout.js";
import type { FieldOrderProfile } from "./profiled-field-order.js";
export const fieldCounterPrefix = "__js2_pgo_wide_";
export const fieldCountChunk = 256;

export function wideFieldCounts(instance: WebAssembly.Instance) {
  const counts = new Map<string, number>();
  for (const [name, read] of Object.entries(instance.exports)) {
    if (!name.startsWith(fieldCounterPrefix)) continue;
    const group: unknown = JSON.parse(name.slice(fieldCounterPrefix.length));
    if (
      !Array.isArray(group) ||
      group.length < 2 ||
      group.length > fieldCountChunk + 1 ||
      !Number.isSafeInteger(group[0]) ||
      typeof read !== "function"
    )
      throw new Error("Invalid wide-field training exports");
    for (const [index, key] of group.slice(1).entries()) {
      const count = read(index);
      if (typeof key !== "string" || !Number.isSafeInteger(count) || count < 0)
        throw new Error("Invalid wide-field training counter");
      const total = (counts.get(key) ?? 0) + count;
      if (!Number.isSafeInteger(total)) throw new Error("Wide-field counter overflow");
      counts.set(key, total);
    }
  }
  if (!counts.size) throw new Error("No wide-field training counters");
  return counts;
}

/** Run a module built with wideFields set to "instrument", collect its
 * successful reads and supply the result as fieldOrderProfile. The names
 * are only hints. Recompilation still verifies slot eligibility. */
export function collectWideFieldProfile(
  instance: WebAssembly.Instance,
): FieldOrderProfile & { readonly wideFields: readonly string[] } {
  const wideFields = [...wideFieldCounts(instance)]
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, FIXED)
    .map(([name]) => name);
  return { schema: "wasmgc-field-order-v1", layouts: [], wideFields };
}
