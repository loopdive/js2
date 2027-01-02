// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9457, #9481) (#11024) One bar per program, cold in blue and on to warm in red. No bar is cut off, and the site has every file they load.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

import { barPosition, speedBar, speedRange, SPEED_TINTS } from "../website/components/benchmark-bar.js";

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

  const lane = { cold: 0.5, warm: 2, first: 0.05, baselineCold: 0.1 };
  const bar = (shown: { cold: number | null; warm: number; first: number | null; baselineCold: number | null }) => {
    vi.stubGlobal("document", new JSDOM().window.document);
    const drawn = speedBar(shown, { ...speedRange([]), from: -2, to: 2 });
    const [cold, warm, track] = drawn.children;
    vi.unstubAllGlobals();
    const parts = [...track.children].map(({ className, style }) => [
      className,
      ...[style.left, style.width].filter(Boolean).map((length) => Math.round(parseFloat(length))),
    ]);
    return {
      figures: [cold, warm].map(({ textContent }) => textContent),
      parts,
      label: drawn.ariaLabel ?? drawn.title,
    };
  };

  it("draws a program blue up to its first run and red on to its warm speed, with V8's two speeds as marks", () => {
    // Cold: half of V8's first run, which is a tenth of V8's warm speed.
    expect(bar(lane)).toEqual({
      figures: ["0.50×", "2.00×"],
      label: "cold 0.50× of V8, warm 2.00× of V8, V8 itself cold 0.10× of warm",
      parts: [
        ["fill cold", 0, 17],
        ["fill warm", 17, 40],
        ["mark cold", 25],
        ["mark warm", 50],
      ],
    });
  });

  it("shows a warm speed below the first run as a line inside the blue", () => {
    const { parts } = bar({ ...lane, first: 10 });
    expect(parts.slice(0, 2)).toEqual([
      ["fill cold", 0, 75],
      ["fill warm", 58, 0],
    ]);
  });

  it("draws only the warm speed of a program whose first run was not measured", () => {
    const { figures, parts } = bar({ ...lane, cold: null, first: null });
    expect(figures).toEqual(["–", "2.00×"]);
    expect(parts[0]).toEqual(["fill warm", 0, 58]);
  });

  it("has a scale that cuts no speed off", () => {
    const range = speedRange([lane, { first: 1e-6, warm: 300, baselineCold: 1e-3 }, { first: null, warm: null }]);
    for (const speed of [1e-6, 0.05, 1, 300]) {
      expect(barPosition(speed, range)).toBeGreaterThan(0);
      expect(barPosition(speed, range)).toBeLessThan(1);
    }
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
