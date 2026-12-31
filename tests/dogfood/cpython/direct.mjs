// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A reference run with missing cases cannot establish full coverage. */
const nonPass = ["errors", "failures", "skipped", "expectedFailures", "unexpectedSuccesses"];

export function referenceRows(report, version, selected) {
  if (
    report.engine !== "embedded-cpython" ||
    report.version !== version ||
    !Array.isArray(report.rows) ||
    report.rows.length !== report.selected
  )
    throw new Error("Expected an unmodified check-cpython report for " + version);
  const index = new Map();
  for (const row of report.rows) {
    if (!/^test(?:\.[A-Za-z_]\w*)+$/.test(row.module) || index.has(row.module))
      throw new Error("Invalid or repeated reference module");
    index.set(row.module, row);
  }
  const names = selected.length ? selected : [...index.keys()];
  if (!names.length || new Set(names).size !== names.length) throw new Error("Empty or repeated module selection");
  return names.map((name) => {
    const row = index.get(name);
    if (
      row?.version !== version ||
      row.status !== "passed" ||
      !Number.isSafeInteger(row.ran) ||
      row.ran <= 0 ||
      row.ran !== row.discovered ||
      !Array.isArray(row.passed) ||
      row.passed.length !== row.ran ||
      row.passed.some((id) => typeof id !== "string" || !id.trim()) ||
      nonPass.some((k) => !Array.isArray(row[k]) || row[k].length)
    )
      throw new Error("No complete reference results for " + name);
    return row;
  });
}

/** Factory-generated classes in test_abc have repeated IDs. Compare multisets. */
export function compareTests(reference, output) {
  const parts = output.split("\nJS2-UNITTEST\n");
  if (parts.length !== 2) throw new Error("Missing or repeated unittest report");
  const lines = parts[1].trimEnd().split("\n");
  const end = lines.pop();
  if (!/^JS2-END(?: \d+){9}$/.test(end)) throw new Error("Invalid unittest counters");
  const [discovered, ran, count, ...issues] = end.split(" ").slice(1).map(Number);
  if (count !== lines.length || lines.some((id) => !id)) throw new Error("Invalid unittest success records");
  const expected = [...reference.passed].sort();
  const actual = [...lines].sort();
  const match =
    discovered === ran &&
    ran === count &&
    count === reference.ran &&
    issues.every((n) => n === 0) &&
    actual.every((id, i) => id === expected[i]);
  return {
    status: match ? "passed" : "incomplete",
    discovered,
    ran,
    passed: lines,
    events: Object.fromEntries(
      ["skipped", "errors", "failures", "expectedFailures", "unexpectedSuccesses", "loaderErrors"].map((k, i) => [
        k,
        issues[i],
      ]),
    ),
  };
}
