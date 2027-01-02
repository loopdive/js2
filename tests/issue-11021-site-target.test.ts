// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// @vitest-environment jsdom
// (#11021) The menu of every page chooses what the whole website shows: every compile target, or one.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { expect, it, vi } from "vitest";

// Node 25 has a `localStorage` of its own, which stores nothing and hides the one of jsdom.
vi.stubGlobal("localStorage", new JSDOM("", { url: "https://js2.test/" }).window.localStorage);

const website = join(import.meta.dirname, "../website");

async function menu() {
  await import("../website/components/site-nav.js" as string);
  const nav = document.createElement("site-nav");
  document.body.replaceChildren(nav);
  const select = nav.shadowRoot!.querySelector<HTMLSelectElement>(".targets select")!;
  await vi.waitFor(() => expect(select.options.length).toBeGreaterThan(0));
  return select;
}

it("offers every target, all of them by default, and keeps the choice for the next page", async () => {
  const select = await menu();
  expect([...select.options].map(({ textContent }) => textContent)).toEqual([
    "All targets",
    "WasmGC",
    "Linear memory",
    "Native",
  ]);
  expect(select.value).toBe("all");
  select.value = "linear";
  select.dispatchEvent(new Event("change"));
  expect(location.search).toBe("?target=linear");
  expect(localStorage.getItem("js2-target")).toBe("linear");
  expect((await menu()).value).toBe("linear");
});

it("is the only control for the target: a page chooses an engine, or the target of its details", () => {
  for (const page of [
    "index.html",
    "public/npm-compat.html",
    "public/benchmarks/performance.html",
    "blog/index.html",
  ]) {
    const html = readFileSync(join(website, page), "utf8");
    expect(html).toContain("<site-nav");
    expect(html).not.toContain("backend-switch");
  }
});
