// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8619 — the test262 files of Date.prototype.toTemporalInstant against the library's source in node.
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { failingTemporalFiles } from "./helpers/temporal-test262.js";

describe.skipIf(!existsSync(new URL("../test262/harness/assert.js", import.meta.url)))("the test262 files", () => {
  it("passes every file of Date.prototype.toTemporalInstant", () => {
    expect(failingTemporalFiles("../Date/prototype/toTemporalInstant")).toEqual({ count: 8, failures: {} });
  }, 60_000);
});
