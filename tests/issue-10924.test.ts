// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { __npmCompatStandaloneBenchmark as entry } from "../benchmarks/typescript-check-emit/entry.mjs";
import { checkDiagnostics } from "../benchmarks/typescript-check-emit/run.mjs";

it("requests all diagnostics only on the extra checker invocation", () => {
  function answer(seed: number) {
    const length = entry(1, seed);
    return Array.from({ length }, (_, i) => String.fromCharCode(entry(0, i))).join("");
  }
  const timed = answer(0);
  expect(timed).toHaveLength(21738);
  const verification = answer(-1);
  checkDiagnostics(timed, verification);
  expect(verification.slice(timed.length + 1).split("\n")).toHaveLength(40);
  expect(answer(0)).toBe(timed);
});
