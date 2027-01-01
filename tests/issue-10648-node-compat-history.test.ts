// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { expect, it } from "vitest";
import { measurement, history } from "../scripts/node/compat-history.mjs";

const source = (file: string) => readFileSync(new URL("../website/" + file, import.meta.url), "utf8");
const records = JSON.parse(source("public/node-compatibility/history.json"));
const sample = {
  node: "v25.0.0",
  every: 1,
  generatedAt: 12345,
  areas: { path: [9, 9], http: [8, 8] },
  engines: {
    js2: {
      node: "v24.24.0",
      every: 5,
      version: "a".repeat(40),
      measuredAt: 1000,
      runUrl: "https://github.com/js-runtimes/js-runtimes.github.io/actions/runs/12",
      areas: { path: [2, 3], http: [0, 2] },
    },
    js2_linear: { areas: { path: [3, 3], http: [2, 2] } },
  },
};

it("counts files for JS² alone and takes what it ran itself", () => {
  const point = measurement(sample);
  expect(point).toMatchObject({
    passed: 2,
    total: 5,
    run: "12",
    measuredAt: 1000,
    node: "v24.24.0",
    every: 5,
    areas: sample.engines.js2.areas,
  });
  const { node, every, ...unnamed } = sample.engines.js2;
  expect(measurement({ ...sample, engines: { js2: unnamed } })).toBeUndefined();
  expect(
    measurement({ ...sample, engines: { js2: { ...sample.engines.js2, areas: { http: [3, 2] } } } }),
  ).toBeUndefined();
  expect(history([point, { ...point, passed: 6 }, { ...point, total: 0 }, undefined])).toEqual([point]);
});

it("keeps the counts of the areas of a run, but only those that add up to its own", () => {
  const point = measurement(sample)!;
  const { areas, ...saved } = point;
  expect(history([point, saved])).toEqual([point]);
  expect(history([saved, point])).toEqual([point]);
  expect(history([point, { ...saved, passed: 3 }])).toEqual([{ ...saved, passed: 3 }]);
  expect(history([{ ...saved, areas: { ...areas, http: [3, 2] } }])).toEqual([]);
});

it("orders real runs, ignoring republication by other engines", () => {
  const first = measurement(sample);
  const next = { ...first, run: "13", measuredAt: 2000 };
  expect(history([next, first, measurement({ ...sample, generatedAt: 23000 })])).toEqual([first, next]);
  expect(records.length).toBeGreaterThanOrEqual(3);
  expect(history(records)).toEqual(records);
});

it.each([
  ["index.html", "./node-compatibility/history.json"],
  ["public/node-compatibility/index.html", "./history.json"],
])("shows the last sample and linked history on %s", async (page, src) => {
  const { window } = new JSDOM(source(page), { runScripts: "outside-only", url: "https://example.test/" });
  try {
    const host = window.document.querySelector("node-test-results")!;
    expect(host.getAttribute("src")).toBe(src);
    const last = records.at(-1);
    const older = { ...last, node: "v20.0.0" };
    const areas = {
      child: [1, 4],
      spawn: [1, 1],
      path: [2, 2],
      quic: [0, 3],
      constructor: [last.passed - 4, last.total - 10],
    };
    const previous = { ...last, measuredAt: last.measuredAt - 86400000, passed: 0 };
    window.fetch = async () => Response.json([older, previous, { ...last, areas, every: 1 }]);
    window.eval(source("components/trend-chart.js"));
    window.eval(source("components/node-module-rates.js"));
    window.eval(source("components/node-test-results.js"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const root = host.shadowRoot!;
    expect(root.querySelector("t262-donut")?.getAttribute("pass")).toBe(String(last.passed));
    expect(root.querySelector("strong")?.textContent).toContain(((100 * last.passed) / last.total).toFixed(1) + "%");
    expect(root.querySelector("li a")?.getAttribute("href")).toContain("/runs/" + last.run);
    expect(root.querySelectorAll("li")).toHaveLength(3);
    expect(root.querySelector("trend-chart")?.shadowRoot?.querySelectorAll("circle")).toHaveLength(2);
    expect(root.querySelector(".scope")?.textContent).toMatch(
      /runs all test files .* Up to .* it ran one in every 5 test files\.$/,
    );
    const modules = root.querySelector("node-module-rates")!.shadowRoot!;
    expect([...modules.querySelectorAll("li")].map((row) => row.title)).toEqual([
      "child_process: 2 passed, 3 failed",
      "path: 2 passed, 0 failed",
      "quic: 0 passed, 3 failed",
      `Command line and others: ${last.passed - 4} passed, ${last.total - last.passed - 6} failed`,
    ]);
  } finally {
    window.close();
  }
});
