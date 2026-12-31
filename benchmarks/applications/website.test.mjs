import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { JSDOM } from "jsdom";
import { renderApplications } from "../../website/components/benchmark-applications.js";
import { validate } from "./report.mjs";
import { scenarios } from "./setup.mjs";

const snapshot = () =>
  JSON.parse(readFileSync(new URL("../../website/public/benchmarks/results/applications.json", import.meta.url)));

function render(data) {
  const page = new JSDOM("<!doctype html><body></body>");
  globalThis.document = page.window.document;
  try {
    const [note, region] = renderApplications(data);
    return { note: note.textContent, rows: [...region.querySelectorAll("tbody tr")].map((r) => r.textContent) };
  } finally {
    delete globalThis.document;
    page.window.close();
  }
}

test("the public snapshot covers every case and shows failures without a time", () => {
  const data = snapshot();
  validate(data, Object.keys(scenarios));
  const result = render(data);
  assert.equal(result.rows.length, Object.keys(scenarios).length);
  assert.ok(result.rows.some((text) => text.startsWith("React SSR")));
  data.rows[1] = { name: "acorn", target: "standalone", status: "failed", phase: "initialization" };
  assert.match(render(data).rows[0], /Failedinitialization/);
  data.rows.pop();
  assert.throws(() => render(data), /Incomplete report/);
});

test("a report with wrong output cannot supply a timing", () => {
  const data = snapshot();
  data.rows[1] = { ...data.rows[0], target: "standalone", digest: "wrong" };
  assert.throws(() => render(data), /Invalid output/);
});

test("present the median and quartiles across processes and reject partial runs", () => {
  const data = snapshot();
  data.verify = false;
  for (const row of data.rows) {
    if (row.status === "verified") row.runs = [7, 5, 9, 3, 1].map((n) => ({ samplesUs: Array(9).fill(n) }));
  }
  assert.match(render(data).rows[0], /5 µsIQR 3–7/);
  data.rows[0].runs[0].samplesUs.pop();
  assert.throws(() => render(data), /Missing timing/);
});
