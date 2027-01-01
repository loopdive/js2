// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9291 — the npm packages page does not offer the retired JS host. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../website/${path}`, import.meta.url), "utf8");

describe("#9291 npm packages page without the JS host", () => {
  it("has no control, chart or speed figure for it", () => {
    for (const file of ["npm-compat-chart.js", "npm-compat-data.js", "npm-compat-details.js"])
      expect(read(`components/${file}`)).not.toMatch(/js-?\s?host|data-target/i);
    expect(read("public/npm-compat.html")).not.toMatch(/JS-host/);
  });
});
