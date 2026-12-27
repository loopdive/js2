// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

const CALENDAR_SOURCE = `
  export function stamp(): number {
    const value = new Date(Date.UTC(2024, 1, 29));
    return value.getUTCFullYear() * 10000 + (value.getUTCMonth() + 1) * 100 + value.getUTCDate();
  }
`;

describe("#3520 C32 date civil support Program ABI ownership", () => {
  it("keeps tracked and untracked Date modules byte-identical", async () => {
    const options = { fileName: "issue-3520-date-civil-byte-parity.ts", target: "standalone" } as const;
    const untracked = await compile(CALENDAR_SOURCE, options);
    const tracked = await compile(CALENDAR_SOURCE, { ...options });
    expect(untracked.success, untracked.errors.map((error) => error.message).join("\n")).toBe(true);
    expect(tracked.success, tracked.errors.map((error) => error.message).join("\n")).toBe(true);
    expect(tracked.binary).toEqual(untracked.binary);
  });

  it("preserves leap-day calendar behavior", async () => {
    const result = await compile(CALENDAR_SOURCE, {
      fileName: "issue-3520-date-civil-runtime.ts",
      target: "standalone",
    });
    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    expect(result.imports).toEqual([]);
    expect(WebAssembly.validate(result.binary)).toBe(true);
    const { instance } = await WebAssembly.instantiate(result.binary, {});
    expect((instance.exports.stamp as () => number)()).toBe(20240229);
  });
});
