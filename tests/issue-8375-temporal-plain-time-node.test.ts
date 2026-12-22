// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — the test262 files of Temporal.PlainTime against the library's source in node. A later type changes the shared
// modules, and this shows whether PlainTime still follows the specification.
import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import { failingTemporalFiles } from "./helpers/temporal-test262.js";

it.skipIf(!existsSync(new URL("../test262/harness/assert.js", import.meta.url)))(
  "passes every PlainTime file but one that needs missing types",
  () => {
    expect(failingTemporalFiles("PlainTime")).toEqual({
      count: 493,
      failures: {
        // It calls `from` of PlainDateTime and of three more types, which do not have it yet.
        "prototype/with/plaintimelike-invalid.js": "Temporal.PlainDateTime.from is not a function",
      },
    });
  },
  120_000,
);
