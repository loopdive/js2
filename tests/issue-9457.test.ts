// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9457) Cold is blue and warm is red in both chart elements, and the published site has every file they load.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { SPEED_TINTS } from "../website/components/benchmark-tints.js";

const read = (path: string) => readFileSync(resolve(import.meta.dirname, "..", path), "utf8");
const CHARTS = ["benchmark-speeds.js", "perf-benchmark-chart.js"];
const imports = (file: string) =>
  [...read(`website/components/${file}`).matchAll(/^import .* from "\.\/(.+)";$/gm)].map(([, name]) => name);

const strongest = (fill: string) => {
  const [red, , blue] = fill
    .match(/rgb\((.+?)\)/)![1]
    .split(",")
    .map(Number);
  return red > blue ? "red" : "blue";
};

describe("cold and warm bars", () => {
  it("draws cold in blue and warm in red, cold first", () => {
    expect(Object.keys(SPEED_TINTS)).toEqual(["cold", "warm"]);
    expect(Object.values(SPEED_TINTS).map(({ fill }) => strongest(fill))).toEqual(["blue", "red"]);
  });

  it.each(CHARTS)("%s takes the shared colours, and the site build copies all it imports", (chart) => {
    expect(imports(chart)).toContain("benchmark-tints.js");
    const build = read("scripts/build-pages.js");
    for (const file of [chart, ...imports(chart)]) {
      expect(existsSync(resolve(import.meta.dirname, "../website/components", file))).toBe(true);
      expect(build).toContain(`"${file}",`);
    }
  });
});
