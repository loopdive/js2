// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import run from "./workload.mjs";
let last = "";
export function __npmCompatStandaloneBenchmark(iterations, seed) {
  if (iterations === 0) return last.charCodeAt(seed);
  let length = 0;
  for (let i = 0; i < iterations; i++) {
    last = run(seed < 0);
    length += last.length;
  }
  return length;
}
