// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8594 — the test262 files of Temporal.PlainDateTime against the library's source in node.
import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import { failingTemporalFiles } from "./helpers/temporal-test262.js";

it.skipIf(!existsSync(new URL("../test262/harness/assert.js", import.meta.url)))(
  "passes every PlainDateTime file",
  () => {
    expect(failingTemporalFiles("PlainDateTime")).toEqual({ count: 773, failures: {} });
  },
  120_000,
);
