// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8516 — the test262 files of Temporal.Duration against the library's source in node.
import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import { failingTemporalFiles } from "./helpers/temporal-test262.js";

it.skipIf(!existsSync(new URL("../test262/harness/assert.js", import.meta.url)))(
  "passes every Duration file",
  () => {
    expect(failingTemporalFiles("Duration")).toEqual({ count: 540, failures: {} });
  },
  120_000,
);
