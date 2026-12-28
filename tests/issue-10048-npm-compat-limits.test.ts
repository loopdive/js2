// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { packagePerfLimits } from "../scripts/lib/npm-compat-limits.mjs";
import { NPM_COMPAT_ALL_PACKAGE_NAMES, npmCompatCatalogEntry } from "./dogfood/npm-compat-catalog.mjs";
import { PACKAGE_ENTRY_LIMITS } from "./dogfood/package-entry-harness.mjs";

describe("#10048 bounded npm performance children", () => {
  it.each([
    "eslint",
    "jest",
    "jsdom",
    "linkedom",
    "lodash",
    "readable-stream",
    "stylelint",
    "tailwindcss",
    "three",
    "webpack",
    "zod",
  ])("uses the entry limits on %s", (name) => {
    expect(NPM_COMPAT_ALL_PACKAGE_NAMES).toContain(name);
    expect(packagePerfLimits(name)).toEqual(PACKAGE_ENTRY_LIMITS);
    expect(packagePerfLimits(name).nodeArgs).toContain("--stack-size=4000");
    expect(packagePerfLimits(name).timeoutMs).toBe(900_000);
  });
  it("increases only the stack for the mime-db JSON table", () => {
    expect(NPM_COMPAT_ALL_PACKAGE_NAMES).toContain("mime-db");
    expect(packagePerfLimits("mime-db")).toEqual({ timeoutMs: 120_000, nodeArgs: ["--stack-size=4000"] });
  });
  it("uses the same TypeScript override as the entry check", () => {
    const { timeoutMs } = npmCompatCatalogEntry("typescript");
    expect(timeoutMs).toBeGreaterThan(PACKAGE_ENTRY_LIMITS.timeoutMs);
    expect(packagePerfLimits("typescript")).toEqual({ ...PACKAGE_ENTRY_LIMITS, timeoutMs });
  });
  it.each(["esbuild", "ws"])("uses the bounded entry worker after both %s drivers timed out", (name) => {
    expect(NPM_COMPAT_ALL_PACKAGE_NAMES).toContain(name);
    expect(packagePerfLimits(name)).toEqual(PACKAGE_ENTRY_LIMITS);
  });
  it.each(["lodash-es", "clsx", "marked", "react", "new-package"])("keeps the short budget for %s", (name) => {
    expect(packagePerfLimits(name)).toEqual({ timeoutMs: 120_000, nodeArgs: [] });
  });
});
