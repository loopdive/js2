// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9457, #9481) Cold is blue and warm is red in every chart, no bar is cut off, and the site has every file they load.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

import { barLength, speedBar, SPEED_TINTS } from "../website/components/benchmark-bar.js";

const read = (path: string) => readFileSync(resolve(import.meta.dirname, "..", path), "utf8");
const CHARTS = ["benchmark-speeds.js", "benchmark-table.js", "npm-compat-chart.js"];
const imports = (file: string): string[] => {
  const direct = [...read(`website/components/${file}`).matchAll(/^import .* from "\.\/(.+)";$/gm)].map(
    ([, name]) => name,
  );
  return [...new Set([...direct, ...direct.flatMap(imports)])];
};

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

  it("makes a faster program's bar longer, up to 64 times the speed of V8", () => {
    const lengths = [0, 0.5, 1, 2, 2.5, 4, 16, 64].map(barLength);
    expect(lengths).toEqual([...new Set(lengths)].sort((left, right) => left - right));
    expect(lengths[1]).toBeCloseTo(lengths[2] / 2);
    expect(lengths.at(-1)).toBeCloseTo(1);
    expect(barLength(1000)).toBe(1);
  });

  it.each([0.57, null])("puts the figure before its bar, for a speed of %s (#10130)", (speed) => {
    vi.stubGlobal("document", new JSDOM().window.document);
    const [figure, track] = speedBar("cold", speed).children;
    vi.unstubAllGlobals();
    expect(figure.textContent).toBe(speed === null ? "–" : "0.57×");
    expect(track.className).toBe("track cold");
  });

  it.each(CHARTS)("%s draws the shared bar, and the site build copies all it needs", (chart) => {
    const files = [chart, ...imports(chart), "benchmark-table.css"];
    expect(files).toContain("benchmark-bar.js");
    const build = read("scripts/build-pages.js");
    for (const file of files) {
      expect(existsSync(resolve(import.meta.dirname, "../website/components", file))).toBe(true);
      expect(build).toContain(`"${file}",`);
    }
  });
});
