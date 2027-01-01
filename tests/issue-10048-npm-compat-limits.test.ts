// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { packagePerfLimits } from "../scripts/lib/npm-compat-limits.mjs";
import { NPM_COMPAT_ALL_PACKAGE_NAMES, npmCompatCatalogEntry } from "./dogfood/npm-compat-catalog.mjs";
import { PACKAGE_ENTRY_LIMITS, packageEntryLimits } from "./dogfood/package-entry-harness.mjs";

describe("#10048 bounded npm performance children", () => {
  it.each([
    "eslint",
    "glob",
    "iconv-lite",
    "jest",
    "jsdom",
    "linkedom",
    "lodash",
    "postcss",
    "readable-stream",
    "stylelint",
    "tailwindcss",
    "three",
    "isexe",
    "which",
    "zod",
  ])("uses the entry limits on %s", (name) => {
    expect(NPM_COMPAT_ALL_PACKAGE_NAMES).toContain(name);
    expect(packagePerfLimits(name)).toEqual(PACKAGE_ENTRY_LIMITS);
    expect(packagePerfLimits(name).nodeArgs).toContain("--stack-size=4000");
    expect(packagePerfLimits(name).timeoutMs).toBe(900_000);
  });
  it("gives ws the time to compile Node's https (#10778)", () => {
    expect(packagePerfLimits("ws")).toEqual({ ...PACKAGE_ENTRY_LIMITS, timeoutMs: 1_800_000 });
  });
  it("increases only the stack for the mime-db JSON table", () => {
    expect(NPM_COMPAT_ALL_PACKAGE_NAMES).toContain("mime-db");
    expect(packagePerfLimits("mime-db")).toEqual({ timeoutMs: 120_000, nodeArgs: ["--stack-size=4000"] });
  });
  it.each(["typescript", "webpack"])("uses the same %s override as the entry check", (name) => {
    const entry = npmCompatCatalogEntry(name);
    const limits = packagePerfLimits(name);
    expect(limits).toEqual(packageEntryLimits(entry));
    expect(limits.timeoutMs).toBeGreaterThan(PACKAGE_ENTRY_LIMITS.timeoutMs);
    // (#10484) A runner has no room for the garbage of this compile.
    expect(limits.nodeArgs).toEqual([...PACKAGE_ENTRY_LIMITS.nodeArgs, "--heap-growing-percent=15"]);
  });
  it.each(["esbuild"])("uses the bounded entry worker after both %s drivers timed out", (name) => {
    expect(NPM_COMPAT_ALL_PACKAGE_NAMES).toContain(name);
    expect(packagePerfLimits(name)).toEqual(PACKAGE_ENTRY_LIMITS);
  });
  it.each(["lodash-es", "clsx", "marked", "react", "new-package"])("keeps the short budget for %s", (name) => {
    expect(packagePerfLimits(name)).toEqual({ timeoutMs: 120_000, nodeArgs: [] });
  });
});
