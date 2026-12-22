// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — the test262 files of Temporal.PlainTime against the library's source in node. A later type changes the shared
// modules, and this shows whether PlainTime still follows the specification.
import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import { failingTemporalFiles } from "./helpers/temporal-test262.js";

const NO_INSTANT = "Right-hand side of 'instanceof' is not an object";

it.skipIf(!existsSync(new URL("../test262/harness/assert.js", import.meta.url)))(
  "passes every PlainTime file but those that need a missing type",
  () => {
    expect(failingTemporalFiles("PlainTime")).toEqual({
      count: 493,
      failures: {
        // The harness compares with `instanceof Temporal.Instant`.
        "prototype/round/smallestunit-plurals-accepted.js": NO_INSTANT,
        "prototype/toString/smallestunit-plurals-accepted.js": NO_INSTANT,
        // It calls `from` of PlainDate, which does not exist, and of four more types without that method.
        "prototype/with/plaintimelike-invalid.js": "Cannot read properties of undefined (reading 'from')",
      },
    });
  },
  120_000,
);
