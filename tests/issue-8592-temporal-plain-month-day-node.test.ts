// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8592 — the test262 files of Temporal.PlainMonthDay against the library's source in node.
import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import { failingTemporalFiles } from "./helpers/temporal-test262.js";

it.skipIf(!existsSync(new URL("../test262/harness/assert.js", import.meta.url)))(
  "passes every PlainMonthDay file but the one that calls Temporal.PlainDateTime.from",
  () => {
    const { count, failures } = failingTemporalFiles("PlainMonthDay");
    expect(count).toBe(199);
    expect(Object.keys(failures)).toEqual(["prototype/with/monthdaylike-invalid.js"]);
  },
  120_000,
);
