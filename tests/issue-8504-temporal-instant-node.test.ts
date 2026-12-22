// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8504 — the test262 files of Temporal.Instant against the library's source in node.
import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import { failingTemporalFiles } from "./helpers/temporal-test262.js";

it.skipIf(!existsSync(new URL("../test262/harness/assert.js", import.meta.url)))(
  "passes every Instant file but those that need a missing method of Duration",
  () => {
    const { count, failures } = failingTemporalFiles("Instant");
    expect(count).toBe(465);
    // They call `negated`, `total` and `toString` of the duration that `since` and `until` return.
    expect(Object.keys(failures)).toEqual([
      "prototype/since/add-subtract.js",
      "prototype/since/argument-zoneddatetime.js",
      "prototype/since/float64-representable-integer.js",
      "prototype/until/add-subtract.js",
      "prototype/until/argument-zoneddatetime.js",
      "prototype/until/float64-representable-integer.js",
    ]);
  },
  120_000,
);
