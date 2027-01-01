// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Identical Node and Bun AOT callers. Keep the output check outside each sample.
import ts from "typescript";
import run, { rounds } from "./workload.mjs";

if (ts.version !== "5.9.3" || rounds !== 8) throw new Error("unexpected workload");
const times = [];
let text;
for (let i = 0; i < rounds + 4; i++) {
  const start = performance.now();
  const result = run();
  times.push(performance.now() - start);
  if (i && text !== result) throw new Error("unstable TypeScript result");
  text = result;
}
console.log(
  JSON.stringify({
    version: typeof Bun === "undefined" ? process.version : Bun.version,
    chars: text.length,
    times,
    // Bun and Node do not consistently use the same maxRSS unit on Darwin.
    peakKiB: typeof Bun === "undefined" ? process.resourceUsage().maxRSS : undefined,
    endKiB: Math.round(process.memoryUsage().rss / 1024),
    text,
    verification: process.argv.includes("verify") ? run(true) : undefined,
  }),
);
