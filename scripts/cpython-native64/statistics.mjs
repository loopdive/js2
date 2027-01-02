// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { createHash } from "node:crypto";
import { parsePython } from "../../packages/frontend-python/src/parser.ts";

// Select one original function by name. Its double ABI comes from the
// _statistics accelerator, including the positional-only parameter rule.
const hash = "b7558385a2005432c0ae74a222866316bf4f9c3ed448555659e7014b1077173a";
const name = "_normal_dist_inv_cdf";

export function statisticsBinding(source) {
  if (createHash("sha256").update(source).digest("hex") !== hash)
    throw new Error("Expected CPython 3.14.6 Lib/statistics.py");
  const original = parsePython(source).find((s) => s.kind === "function" && s.name === name);
  const parameters = original.parameters.map((p) => p.name);
  // Bridge the three imported math names. Keep the original body and its
  // source positions, including all three approximation regions.
  const helpers = ["fabs", "log", "sqrt"].map((fn) => `def ${fn}(x: float) -> float:\n    return math.${fn}(x)\n`);
  const [entry] = parsePython(`def call_${name}(p: float, mu: float, sigma: float) -> float:
    if p <= 0.0 or p >= 1.0:
        raise ValueError("inv_cdf undefined for these parameters")
    return ${name}(p, mu, sigma)
`);
  if (parameters.join() !== entry.parameters.map((p) => p.name).join())
    throw new Error("Unexpected statistics signature");
  const typed = { ...original, parameters: entry.parameters, returns: entry.returns };
  return {
    statements: [...parsePython("import math\n" + helpers.join("\n")), typed, entry],
    library: {
      name: "_statistics",
      doc: "Accelerators for the statistics module.\n",
      methods: [{ name, parameters, positional: true, result: "float" }],
    },
  };
}
