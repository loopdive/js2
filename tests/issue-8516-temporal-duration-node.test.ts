// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8516 — the test262 files of Temporal.Duration against the library's source in node.
import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { failingTemporalFiles } from "./helpers/temporal-test262.js";

const FILES = new URL("../test262/test/built-ins/Temporal/Duration/", import.meta.url);

it.skipIf(!existsSync(new URL("../test262/harness/assert.js", import.meta.url)))(
  "passes every Duration file but those that use a time zone or PlainMonthDay",
  () => {
    const { count, failures } = failingTemporalFiles("Duration");
    const failed = Object.keys(failures);
    expect(count).toBe(540);
    expect(failed.length).toBe(62);
    const needed = /ZonedDateTime|timeZone|\[UTC\]|calendar-temporal/;
    expect(failed.filter((file) => !needed.test(readFileSync(new URL(file, FILES), "utf8")))).toEqual([]);
  },
  120_000,
);
