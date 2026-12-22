// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8576 — the test262 files of Temporal.Now and of the object Temporal itself against the library's source in node.
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { failingTemporalFiles } from "./helpers/temporal-test262.js";

describe.skipIf(!existsSync(new URL("../test262/harness/assert.js", import.meta.url)))("the test262 files", () => {
  it("passes every file of Temporal.Now", () => {
    expect(failingTemporalFiles("Now")).toEqual({ count: 66, failures: {} });
  }, 60_000);

  it("passes the files of the object Temporal but the one that asks for every type", () => {
    expect(failingTemporalFiles("toStringTag")).toEqual({ count: 2, failures: {} });
    expect(failingTemporalFiles(".", { recursive: false })).toEqual({
      count: 3,
      failures: { "getOwnPropertyNames.js": "PlainYearMonth" },
    });
  });
});
