// #9531 — the homepage's edition slider stayed empty on linear memory: it loaded a default
// file before the page named one, and that file's late 404 erased the slider.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { measured } from "./helpers/landing-page.js";

const COMPONENTS = join(import.meta.dirname, "..", "website", "components");
const RESULTS = "https://js2.test/benchmarks/results/";
const editions = [{ edition: "ES5", pass: 90, fail: 10, ce: 0, skip: 0, total: 100, pct: 90 }];
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("#9531 — the edition slider", () => {
  let window: JSDOM["window"];
  let answerMissing: () => void;
  const requests: string[] = [];

  beforeAll(async () => {
    ({ window } = new JSDOM("<!doctype html><body></body>", { url: "https://js2.test/", runScripts: "outside-only" }));
    window.fetch = ((href: string) => {
      requests.push(href);
      if (href.includes("missing")) return new Promise((resolve) => (answerMissing = () => resolve({ ok: false })));
      return Promise.resolve({ ok: true, json: async () => measured("standalone", { editions }) });
    }) as never;
    window.eval(readFileSync(join(COMPONENTS, "t262-view-state.js"), "utf8"));
    for (const name of ["HTMLElement", "CustomEvent", "customElements", "document", "location"])
      vi.stubGlobal(name, (window as unknown as Record<string, unknown>)[name]);
    vi.stubGlobal("window", window);
    vi.stubGlobal("t262ViewState", (window as unknown as Record<string, unknown>).t262ViewState);
    // @ts-expect-error — plain JS module without type declarations
    await import("../website/components/t262-charts.js");
  });
  afterAll(() => vi.unstubAllGlobals());

  const addTimeline = () => window.document.body.appendChild(window.document.createElement("t262-edition-timeline"));

  it("loads nothing until the page names a file", async () => {
    addTimeline();
    await settle();
    expect(requests).toEqual([]);
  });

  it("keeps its editions when an earlier file fails late", async () => {
    const timeline = addTimeline();
    timeline.setAttribute("src", `${RESULTS}missing.json`);
    await settle();
    timeline.setAttribute("src", `${RESULTS}test262-standalone-editions.json`);
    await settle();
    answerMissing();
    await settle();
    expect(timeline.shadowRoot!.querySelectorAll(".marker").length).toBeGreaterThan(0);
  });
});
