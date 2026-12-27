// #9154 — the default view of the trend graph draws the JS host and direct
// codegen behind the selected backend. The JS-host history exists only among the direct
// path's files; asking for it under results/ir/ left the graph without that lane.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const COMPONENTS = join(import.meta.dirname, "..", "website", "components");
const IR_RUN = {
  compilerPath: "ir",
  requestedCompilerPath: "ir",
  measurementState: "measured",
  compilerPathVerified: false,
  executionCompilerPath: "unknown",
  mode: { target: "standalone" },
  attemptedCases: 100,
  completedCases: 100,
  skippedCases: 0,
  compileErrorCases: 0,
  compileTimeoutCases: 0,
  verifiedExecutionCases: 0,
  unverifiedExecutionCases: 100,
};
const RUNS: Record<string, unknown> = {
  "/benchmarks/results/runs/index.json": [
    { timestamp: "2026-03-18T00:00:00Z", gitHash: "aaaaaaaa", pass: 30, total: 100 },
    { timestamp: "20261011-212436", gitHash: "bbbbbbbb", pass: 81, total: 100 },
  ],
  "/benchmarks/results/runs/standalone-index.json": [
    { timestamp: "20260804-030251", gitHash: "cccccccc", pass: 62, total: 100 },
    { timestamp: "20261224-183453", gitHash: "dddddddd", pass: 88, total: 100 },
  ],
  "/benchmarks/results/ir/runs/standalone-index.json": {
    ...IR_RUN,
    runs: [
      { timestamp: "2026-10-28T10:55:42Z", baseline_sha: "e".repeat(40), summary: { pass: 9, total: 100 } },
      { timestamp: "2026-12-24T21:41:53Z", baseline_sha: "f".repeat(40), summary: { pass: 95, total: 100 } },
    ],
  },
};

describe("#9154 — the trend graph's default view", () => {
  let dom: JSDOM;
  let root: ShadowRoot;
  let points: Record<string, number | null>[];

  beforeAll(async () => {
    dom = new JSDOM("<!doctype html><body></body>", { url: "https://js2.test/", runScripts: "outside-only" });
    const { window } = dom;
    window.fetch = (async (href: string) => {
      const data = RUNS[new URL(href, "https://js2.test/").pathname];
      return data ? { ok: true, json: async () => data } : { ok: false };
    }) as unknown as typeof fetch;
    window.eval(readFileSync(join(COMPONENTS, "t262-view-state.js"), "utf8"));
    window.customElements.define("trend-chart", class extends window.HTMLElement {});
    for (const name of ["HTMLElement", "customElements", "document", "location", "t262ViewState"])
      vi.stubGlobal(name, (window as unknown as Record<string, unknown>)[name]);
    // @ts-expect-error — plain JS module without type declarations
    await import("../website/components/t262-conformance-trend.js");
    const trend = window.document.createElement("t262-conformance-trend");
    window.document.body.append(trend);
    root = trend.shadowRoot!;
    const chart = root.querySelector("trend-chart") as unknown as { data?: typeof points };
    await vi.waitFor(() => expect(chart.data).toBeDefined());
    points = chart.data!;
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    dom.window.close();
  });

  const note = (lane: string) => root.querySelector(`[data-lane="${lane}"] .note`)!.textContent;

  it("draws all three lanes", () => {
    for (const lane of ["selected", "direct", "host"])
      expect(
        points.some((point) => (point[lane] ?? 0) > 0),
        lane,
      ).toBe(true);
  });

  it("starts the main line at its first measured run instead of at zero", () => {
    expect(points[0]!.selected).toBeNull();
    expect(points.map((point) => point.selected)).not.toContain(0);
  });

  it("names each lane's newest figure, commit and date", () => {
    expect(note("selected")).toBe("95.0% · commit ffffffff · 2026-12-24");
    expect(note("direct")).toBe("88.0% · commit dddddddd · 2026-12-24");
    expect(note("host")).toBe("81.0% · commit bbbbbbbb · 2026-10-11");
  });

  it("marks linear memory and native programs as not measured, and links no lane (#9212, #9904)", () => {
    for (const lane of ["otherBackend", "thirdBackend"]) {
      expect(note(lane)).toBe("not measured yet");
      expect(points.every((point) => point[lane] === null)).toBe(true);
    }
    expect(root.querySelector(".legend a")).toBeNull();
  });
});
