// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8535 — the test262 files of Temporal.PlainYearMonth against the library's source in node.
import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import { failingTemporalFiles } from "./helpers/temporal-test262.js";

it.skipIf(!existsSync(new URL("../test262/harness/assert.js", import.meta.url)))(
  "passes every PlainYearMonth file",
  () => {
    expect(failingTemporalFiles("PlainYearMonth")).toEqual({ count: 509, failures: {} });
  },
  120_000,
);
