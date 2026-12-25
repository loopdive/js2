// #9326 — the edition slider's last stop counts all of test262: the editions, the next
// draft, proposals, staging and Intl. Its history starts at the first run that measured them all.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { measured } from "./helpers/landing-page.js";

const COMPONENTS = join(import.meta.dirname, "..", "website", "components");
const group = (edition: string, pass: number, total: number) => ({
  edition,
  pass,
  fail: total - pass,
  ce: 0,
  skip: 0,
  total,
  pct: Math.round((100 * pass) / total),
});
const EDITIONS = [group("ES5", 90, 100), group("ES2026", 50, 100), group("ES2027", 30, 60), group("Proposals", 10, 40)];
const COMPLETE = [...EDITIONS, group("Staging", 1100, 1483), group("Intl (ECMA-402)", 200, 3357)];

type Detail = { displayValue: string; copy: string; captionMain: string; outsideRows: { edition: string }[] };
let window: JSDOM["window"];
let t262AllTestsExtract: (run: unknown) => unknown;
let editions = EDITIONS;

/** The timeline at its last stop, with `rows` as the published editions. */
async function lastStop(rows: typeof EDITIONS) {
  editions = rows;
  const timeline = window.document.createElement("t262-edition-timeline");
  timeline.setAttribute("reference-timestamp", "2026-12-25T00:00:00Z");
  timeline.setAttribute("show-all-stop", "");
  timeline.setAttribute("src", "https://js2.test/benchmarks/results/test262-standalone-editions.json");
  let detail: Detail | undefined;
  timeline.addEventListener("edition-change", (event) => (detail = (event as CustomEvent<Detail>).detail));
  window.document.body.append(timeline);
  await vi.waitFor(() => expect(detail).toBeDefined());
  timeline.setAttribute("value", "overall+proposal");
  await vi.waitFor(() => expect(timeline.shadowRoot!.querySelector(".marker.active")).not.toBeNull());
  const markers = [...timeline.shadowRoot!.querySelectorAll(".marker .label")].map((node) => node.textContent);
  return { detail: detail!, lastMarker: markers.at(-1) };
}

describe("#9326 — the last stop of the edition slider", () => {
  beforeAll(async () => {
    ({ window } = new JSDOM("<!doctype html><body></body>", { url: "https://js2.test/", runScripts: "outside-only" }));
    window.fetch = (async () => ({ ok: true, json: async () => measured("standalone", { editions }) })) as never;
    window.eval(readFileSync(join(COMPONENTS, "t262-view-state.js"), "utf8"));
    window.customElements.define("trend-chart", class extends window.HTMLElement {});
    for (const name of ["window", "HTMLElement", "CustomEvent", "customElements", "document", "location"])
      vi.stubGlobal(name, name === "window" ? window : (window as unknown as Record<string, unknown>)[name]);
    vi.stubGlobal("t262ViewState", (window as unknown as Record<string, unknown>).t262ViewState);
    // @ts-expect-error — plain JS module without type declarations
    ({ t262AllTestsExtract } = await import("../website/components/t262-conformance-trend.js"));
    return () => vi.unstubAllGlobals();
  });

  it("is all of test262 and names the groups outside the editions", async () => {
    const { detail, lastMarker } = await lastStop(COMPLETE);
    expect([detail.displayValue, detail.captionMain, lastMarker]).toEqual(Array(3).fill("All of test262"));
    expect(detail.copy).toContain("Proposals 10 of 40, Staging 1,100 of 1,483, Intl (ECMA-402) 200 of 3,357");
    expect(detail.outsideRows.map(({ edition }) => edition)).toEqual(["Proposals", "Staging", "Intl (ECMA-402)"]);
  });

  it("does not claim all of test262 for results that lack staging and Intl", async () => {
    const { detail, lastMarker } = await lastStop(EDITIONS);
    expect([detail.captionMain, lastMarker]).toEqual(["ECMAScript + proposals", "Proposals"]);
  });

  it("has a history from the first run that measured them all", () => {
    const run = (staging?: object) => ({
      timestamp: "2026-12-26T00:00:00Z",
      summary: { pass: 90, total: 100, by_category: { staging } },
      full_summary: { pass: 95, total: 130 },
    });
    expect(t262AllTestsExtract(run())).toBeNull();
    expect(t262AllTestsExtract({ timestamp: "20261224-183453", pass: 88, total: 100 })).toBeNull();
    expect(t262AllTestsExtract(run({ total: 20 }))).toEqual({
      pass: 95,
      total: 130,
      timestampRaw: "2026-12-26T00:00:00Z",
    });
  });
});
