// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { GENERAL_CATEGORY_LEAF_NAMES } from "../src/runtime/wasmgc/values/regexp-pattern-compiler/unicode.js";
import { generalCategorySpans, hostUnicodeClassRanges } from "../src/shared/contracts/regexp-unicode-ranges.js";

it("#9293 — one scan for all categories finds the ranges that a scan for each finds", { timeout: 60_000 }, () => {
  const refused = (reason: string) => new RangeError(reason);
  const expected = GENERAL_CATEGORY_LEAF_NAMES.flatMap((name, category) =>
    hostUnicodeClassRanges(`\\p{${name}}`, "u", refused).map(([first]) => (first << 5) | category),
  );
  expect(generalCategorySpans(GENERAL_CATEGORY_LEAF_NAMES)).toEqual(expected.sort((a, b) => a - b));
});
