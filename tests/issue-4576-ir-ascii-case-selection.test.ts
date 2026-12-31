// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#4576 issue-4576-ir-ascii-case-selection", () => {
  itAnswersAsNode([
    [
      "selects compact native case helpers only from proven-ASCII IR receiver evidence",
      `export function asciiUpper(): string { return "alpha".toUpperCase(); }
export function asciiLower(): string {
  const value = "BRAVO";
  return value.toLowerCase();
}
export function unicodeUpper(): string { return "straße".toUpperCase(); }
export function dynamicUpper(value: string): string { return value.toUpperCase(); }`,
      { asciiUpper: [], asciiLower: [], unicodeUpper: [], dynamicUpper: ["abc"] },
    ],
  ]);
});
