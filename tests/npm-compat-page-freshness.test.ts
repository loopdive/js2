// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The dashboard must not present ONE measurement time over a corpus whose
 * packages were measured at different moments.
 *
 * WHY: until 2026-08-23 every package was measured in one run, so the
 * artifact's `generatedAt` really was when every number on the page was taken,
 * and the header rendered it directly. The per-package split (#4796) ended
 * that: packages now measure in independent CI rows, the fast 22 promote about
 * 12 minutes after a merge, and react-dom (3-4 h) and lit (~40 min) promote on
 * their own cadence. On the day of the split the page said "measured
 * 2026-08-23 15:27 UTC" above react-dom figures from 2026-08-20 — a 3-day skew
 * presented as a single moment.
 *
 * These assertions pin the two halves of the fix: the header describes the
 * SPREAD and names who is behind, and every card carries its own timestamp so
 * freshness reads as a per-package property rather than an exception.
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error — plain JS module without type declarations
import { measuredSummary } from "../website/components/npm-compat-data.js";

describe("npm-compat page header describes the measurement SPREAD", () => {
  it("shows a single timestamp when every package was measured in the same run", () => {
    const text = measuredSummary({
      generatedAt: "2026-08-23T15:27:53.000Z",
      measuredRange: {
        oldest: "2026-08-23T15:20:00.000Z",
        newest: "2026-08-23T15:27:53.000Z",
      },
      refresh: {
        status: "complete",
        stalePackages: [],
        freshCount: 24,
        totalCount: 24,
      },
    });

    expect(text).toBe("2026-08-23 15:27 UTC");
  });

  it("names the packages left behind and how old they are", () => {
    const text = measuredSummary({
      generatedAt: "2026-08-23T15:27:53.000Z",
      measuredRange: {
        oldest: "2026-08-20T18:44:18.000Z",
        newest: "2026-08-23T15:27:53.000Z",
      },
      refresh: {
        status: "partial",
        stalePackages: ["lit", "react-dom"],
        freshCount: 22,
        totalCount: 24,
      },
    });

    expect(text).toContain("2026-08-23 15:27 UTC");
    expect(text).toContain("lit, react-dom");
    expect(text).toContain("2026-08-20 18:44 UTC");
  });

  it("falls back to generatedAt for an artifact written before measuredRange existed", () => {
    const text = measuredSummary({ generatedAt: "2026-08-20T18:44:18.000Z" });
    expect(text).toBe("2026-08-20 18:44 UTC");
  });

  it("counts many packages left behind instead of naming them", () => {
    const text = measuredSummary({
      generatedAt: "2026-08-23T15:27:53.000Z",
      measuredRange: { oldest: "2026-08-20T18:44:18.000Z", newest: "2026-08-23T15:27:53.000Z" },
      refresh: { stalePackages: ["a", "b", "c", "d", "e", "f"], totalCount: 24 },
    });
    expect(text).toBe("2026-08-23 15:27 UTC · 6 of 24 packages measured earlier, the first on 2026-08-20 18:44 UTC");
  });
});

it("names only previously measured packages in the stale date summary", () => {
  const text = measuredSummary({
    generatedAt: "2026-12-27T10:00:00Z",
    refresh: { stalePackages: ["react", "linkedom"], freshCount: 1, totalCount: 3 },
    packages: [{ name: "react" }, { name: "linkedom", tests: { status: "refresh-failed" } }],
  });
  expect(text).toContain("react measured earlier");
  expect(text).toContain("1 without a report");
  expect(text).not.toContain("linkedom");
});
