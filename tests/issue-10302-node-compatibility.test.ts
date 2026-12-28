import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const homepage = readFileSync(new URL("../website/index.html", import.meta.url), "utf8");
const section = homepage.split('id="node-compatibility">')[1]?.split("</section>")[0] ?? "";
const csv = readFileSync(new URL("../website/public/node-compatibility.csv", import.meta.url), "utf8");
const results = csv
  .trim()
  .split("\n")
  .slice(1)
  .map((line) => line.split(","));

it("links to the Node.js results and their per-file download", () => {
  expect(homepage).toContain('href="#node-compatibility"');
  expect(section).toContain('href="./node-compatibility.csv" download');
  expect(new Set(results.map((row) => row[1])).size).toBe(results.length);
});

it("counts js2 tests and upstream Node.js files separately, including the Windows-only skip", () => {
  const suites = results.filter(([suite]) => suite === "js2");
  const upstream = results.filter(([suite]) => suite === "node-v24.24.0");
  expect(section).toContain("Node.js v24.24.0");
  expect(section).toContain(`${suites.length} suites`);
  expect(upstream.filter((row) => row[2] !== row[3])).toEqual([
    [
      "node-v24.24.0",
      "test/parallel/test-path-win32-normalize-device-names.js",
      "0",
      "1",
      "1..0 # Skipped: Windows only",
    ],
  ]);
  for (const group of [suites, upstream]) {
    const passed = group.reduce((sum, row) => sum + Number(row[2]), 0);
    const total = group.reduce((sum, row) => sum + Number(row[3]), 0);
    expect(section).toContain(`<strong>${passed} / ${total}</strong>`);
    expect(section).toContain(`value="${passed}" max="${total}"`);
  }
});
