// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { expect, it } from "vitest";

const homepage = readFileSync(new URL("../website/index.html", import.meta.url), "utf8");
const { document } = new JSDOM(homepage).window;
const section = document.getElementById("node-compatibility")!;

function downloadRows(file: string): string[][] {
  expect(section.querySelector(`a[href="./${file}"][download]`)).not.toBeNull();
  const csv = readFileSync(new URL(`../website/public/${file}`, import.meta.url), "utf8");
  return csv
    .trim()
    .split("\n")
    .slice(1)
    .map((line) => line.split(","));
}

it("links to the Node.js report, runnable examples and instructions for the measured workerd build", () => {
  expect(document.querySelector('a[href="#node-compatibility"]')).not.toBeNull();
  expect(section.querySelector('a[href="./demos/node/"]')).not.toBeNull();
  const experiment = section.querySelector(".node-workerd")!;
  expect(experiment.querySelector('a[href*="/examples/workerd-node/README.md#"]')?.getAttribute("href")).toMatch(
    /^https:\/\/github\.com\/loopdive\/js2\/blob\/[a-f0-9]{40}\//,
  );
  expect(experiment.querySelector("progress")).toBeNull();
});

it("counts js2 tests and upstream Node.js files separately, including the Windows-only skip", () => {
  const results = downloadRows("node-compatibility.csv");
  expect(new Set(results.map((row) => row[1])).size).toBe(results.length);
  const suites = results.filter(([suite]) => suite === "js2");
  const upstream = results.filter(([suite]) => suite === "node-v24.24.0");
  expect(section.textContent).toContain("Node.js v24.24.0");
  expect(section.textContent).toContain(`${suites.length} suites`);
  expect(upstream.filter((row) => row[2] !== row[3])).toEqual([
    [
      "node-v24.24.0",
      "test/parallel/test-path-win32-normalize-device-names.js",
      "0",
      "1",
      "1..0 # Skipped: Windows only",
    ],
  ]);
  const cards = section.querySelectorAll(".node-results article");
  expect(cards).toHaveLength(2);
  for (const [index, group] of [suites, upstream].entries()) {
    const passed = group.reduce((sum, row) => sum + Number(row[2]), 0);
    const total = group.reduce((sum, row) => sum + Number(row[3]), 0);
    const card = cards[index];
    expect(card.querySelector("strong")?.textContent).toBe(`${passed} / ${total}`);
    expect(card.querySelector("progress")).toMatchObject({ value: passed, max: total });
  }
});

it("shows the 4 KiB median and p95 for every server in the latency download", () => {
  const timings = downloadRows("workerd-http-latency.csv");
  expect(timings).toHaveLength(8);
  expect(new Set(timings.map(([mode]) => mode)).size).toBe(timings.length);
  const table = section.querySelector(".node-workerd")!.querySelector("table")!;
  expect(table.caption?.textContent).toContain("4 KiB");
  const rows = Array.from(table.tBodies[0]!.rows, (row) => Array.from(row.cells, (cell) => cell.textContent));
  expect(rows).toEqual(timings.map(([, server, , , , median, p95]) => [server, median, p95]));
});
