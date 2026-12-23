// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";

import { NPM_COMPAT_CATALOG_NAMES } from "./dogfood/npm-compat-catalog.mjs";
import {
  buildNpmCompatPerfDriver,
  NPM_COMPAT_PERF_BENCHMARK_EXPORT,
  NPM_COMPAT_PERF_PACKAGE_NAMES,
  NPM_COMPAT_PERF_SPECS,
} from "./dogfood/npm-compat-perf-specs.mjs";

const LEGACY_PACKAGES = ["acorn", "marked", "clsx", "cookie", "eslint", "prettier", "react"];

describe("npm compatibility performance coverage", () => {
  it("has one workload spec for every curated package", () => {
    const expected = new Set([...LEGACY_PACKAGES, ...NPM_COMPAT_CATALOG_NAMES]);
    expect(new Set(NPM_COMPAT_PERF_PACKAGE_NAMES)).toEqual(expected);
  });

  it("gives every package a static and a runtime-dynamic standalone driver, state inside the export", () => {
    for (const [name, spec] of Object.entries(NPM_COMPAT_PERF_SPECS)) {
      expect(spec.staticInput, name).toEqual(expect.any(String));
      expect(spec.dynamicInput, name).toEqual(expect.any(Function));
      expect(spec.dynamicSource, name).toEqual(expect.any(String));
      expect(spec.nativeOperation, name).toEqual(expect.any(Function));
      for (const [lane, params] of [
        ["standalone-static", "iterations"],
        ["standalone-dynamic", "iterations, seed"],
      ]) {
        const driver = buildNpmCompatPerfDriver(spec, "./package/index.js", lane);
        expect(driver, `${name} ${lane}`).toContain(`export function ${NPM_COMPAT_PERF_BENCHMARK_EXPORT}(${params})`);
        // (#8054) The Prepared path refuses top-level driver state: only the import and the export are top level.
        const topLevel = driver.split("\n").filter((line) => /^\S/.test(line) && line !== "}");
        expect(topLevel, `${name} ${lane}`).toEqual([
          expect.stringMatching(/^import /),
          expect.stringMatching(/^export function /),
        ]);
      }
    }
  });
});
