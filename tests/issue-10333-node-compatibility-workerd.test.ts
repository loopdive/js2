// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { expect, it } from "vitest";

const homepage = readFileSync(new URL("../website/index.html", import.meta.url), "utf8");
const { document } = new JSDOM(homepage).window;
const section = document.querySelector("#node-compatibility")!;
const experiment = section.querySelector("#node-workerd")!;

it("keeps local workerd measurements separate from the port tests and links their source revision", () => {
  expect(section.querySelector('a[href="./demos/node/"]')).toBeTruthy();
  expect(section.querySelectorAll("progress")).toHaveLength(2);
  expect(experiment.querySelector("progress")).toBeNull();
  const links = Array.from(experiment.querySelectorAll("a"), (link) => new URL(link.href));
  expect(links.map((link) => link.hash)).toEqual(["#local-http-latency", "#build-the-server-and-llhttp-as-one-module"]);
  expect(new Set(links.map((link) => link.pathname)).size).toBe(1);
  expect(links[0]!.href).toMatch(
    /^https:\/\/github\.com\/loopdive\/js2\/blob\/[a-f0-9]{40}\/examples\/workerd-node\/README\.md#/,
  );
});

it("compares eight servers on the same 4 KiB echo, with the 95th percentile beside the median", () => {
  const details = experiment.querySelector("details")!;
  expect(details.querySelector("summary")?.textContent).toContain("Node.js");
  const table = details.querySelector("table")!;
  expect(table.caption?.textContent).toContain("4 KiB");
  const cells = (row: HTMLTableRowElement) => Array.from(row.cells, (cell) => cell.textContent);
  expect(cells(table.tHead!.rows[0]!)).toEqual(["Server", "Median", "p95"]);
  const rows = Array.from(table.tBodies[0]!.rows, cells);
  expect(rows).toHaveLength(8);
  expect(new Set(rows.map(([server]) => server)).size).toBe(8);
  expect(rows).toContainEqual(["Native Node.js", "0.561", "1.210"]);
  expect(rows).toContainEqual(["One module (SIMD copies)", "3.682", "14.550"]);
  for (const [, median, p95] of rows) {
    expect(Number(median)).toBeGreaterThan(0);
    expect(Number(p95)).toBeGreaterThanOrEqual(Number(median));
  }
});
