// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9457, #9481) (#11024) One bar per program, cold in blue and on to warm in red. No bar is cut off, and the site has every file they load.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

import { speedBar, speedRange, speedScale, SPEED_TINTS } from "../website/components/benchmark-bar.js";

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

  type Lane = { cold: number | null; warm: number | null };
  const bar = (shown: Lane, others: Lane[] = []) => {
    vi.stubGlobal("document", new JSDOM().window.document);
    const drawn = speedBar(shown, speedRange([shown, ...others]));
    const [cold, warm, track] = drawn.children;
    vi.unstubAllGlobals();
    return {
      figures: [cold, warm].map(({ textContent }) => textContent),
      /** The end of each bar, and the place of the mark, in percent of the track without the room behind the scale. */
      ends: Object.fromEntries(
        [...track.children].map(({ className, style }) => [
          className,
          Math.round(Number.parseFloat(className.startsWith("mark") ? style.left : style.width) * 1.05),
        ]),
      ),
      label: drawn.title,
    };
  };

  it("draws cold and warm on a linear scale, where one mark is V8 in the same state", () => {
    expect(bar({ cold: 0.5, warm: 1.5 })).toEqual({
      figures: ["0.50×", "1.50×"],
      label: "cold 0.50× of V8, warm 1.50× of V8",
      ends: { "fill cold": 25, "fill warm": 75, "mark warm": 50 },
    });
  });

  it("draws only the speed that was measured", () => {
    const { figures, ends } = bar({ cold: null, warm: 2 });
    expect(figures).toEqual(["–", "2.00×"]);
    expect(ends).toEqual({ "fill warm": 100, "mark warm": 50 });
  });

  it("lets a program far beyond the others leave the scale, and the scale grow when many are", () => {
    const usual = { cold: 0.5, warm: 1 };
    const fast = { cold: 7, warm: 0.5 };
    expect(bar(fast, [usual]).ends).toEqual({ "fill cold beyond": 105, "fill warm": 25, "mark warm": 50 });
    expect(bar(fast, [fast, { cold: 8, warm: 9 }]).ends).toMatchObject({ "fill cold": 70, "mark warm": 10 });
  });

  it("names the steps of the scale, the mark, and the arrow only where a bar has one", () => {
    const headingOf = (...lanes: Lane[]) => {
      vi.stubGlobal("document", new JSDOM().window.document);
      const heading = speedScale(speedRange(lanes, { baseline: "CPython" }));
      vi.unstubAllGlobals();
      return ["scale", "key"].map((part) =>
        [...heading.querySelectorAll(`.${part} > span`)].map(({ textContent }) => textContent),
      );
    };
    expect(headingOf({ cold: 0.5, warm: 2 })).toEqual([
      ["0×", "0.5×", "1×", "1.5×", "2×"],
      ["CPython (1×)", "higher is better"],
    ]);
    expect(headingOf({ cold: 300, warm: 200 })).toEqual([
      ["0×", "25×", "50×", "75×", "100×"],
      ["CPython (1×)", "beyond the scale", "higher is better"],
    ]);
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
