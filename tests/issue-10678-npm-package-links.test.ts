// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, expect, it } from "vitest";

const read = (file: string) => readFileSync(new URL("../website/" + file, import.meta.url), "utf8");
const sources = JSON.parse(read("public/npm-package-links.json"));
const windows: JSDOM[] = [];
afterEach(() => {
  for (const dom of windows.splice(0)) dom.window.close();
});

async function cards(packages: object[], links: unknown) {
  const dom = new JSDOM(read("public/npm-compat.html"), { runScripts: "outside-only" });
  windows.push(dom);
  const el = dom.window.document.querySelector("npm-compat-chart")!;
  dom.window.fetch = async (url) => {
    if (url === el.getAttribute("src")) return Response.json({ packages, generatedAt: "2026-12-31T00:00:00Z" });
    if (url === "./npm-package-links.json" && links) return Response.json(links);
    throw new Error("offline");
  };
  dom.window.eval(read("components/npm-package-links.js"));
  dom.window.eval(read("components/npm-compat-chart.js"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const result = Array.from(el.shadowRoot!.querySelectorAll(".card"));
  expect(result).toHaveLength(packages.length);
  return result;
}

it("links pinned declarations and upstream tests, including scoped packages", async () => {
  const packages = Object.keys(sources).map((key) => {
    const at = key.lastIndexOf("@");
    return { name: key.slice(0, at), version: key.slice(at + 1), entryFile: "index.js" };
  });
  const result = await cards(packages, sources);
  for (const card of result) {
    const [types, test] = Array.from(card.querySelectorAll<HTMLAnchorElement>(".source-link"));
    expect(types?.href).toMatch(/^https:\/\/unpkg\.com\/.+@\d+\.\d+\.\d+\/.+\.[cm]?ts$/);
    if (test?.hostname === "unpkg.com") expect(test.href).toMatch(/^https:\/\/unpkg\.com\/.+@\d+\.\d+\.\d+\/test\//);
    else expect(test?.href).toMatch(/^https:\/\/github\.com\/[^/]+\/[^/]+\/blob\/[0-9a-f]{40}\//);
    const name = card.querySelector(".name")!.textContent;
    if (name === "which") expect(types?.textContent).toContain("@types/which@3.");
    if (name === "@types/node") expect(test?.textContent).toContain("approximate");
  }
});

it("keeps the card usable without matching references", async () => {
  const packages = [{ name: "acorn", version: "0.0.0", entryFile: "index.js" }];
  for (const links of [
    undefined,
    sources,
    { "acorn@0.0.0": { types: "javascript:alert(1)", test: "https://github.com.invalid/" } },
  ]) {
    const [card] = await cards(packages, links);
    if (!links)
      expect(card!.ownerDocument.querySelector("#benchmark-sources a")?.getAttribute("href")).toBe(
        "./npm-package-links.json",
      );
    expect(card!.querySelector(".source-link")).toBeNull();
    expect(card!.querySelector(".entry")?.textContent).toBe("index.js");
  }
});

it("shares references with the sample-call table without blocking the results (#10679)", async () => {
  const dom = new JSDOM(read("public/npm-compat.html"), { runScripts: "outside-only" });
  windows.push(dom);
  const el = dom.window.document.querySelector("npm-sample-calls")!;
  const packages = ["escape-html", "lodash.merge"].map((name) => {
    const key = Object.keys(sources).find((key) => key.startsWith(name + "@"))!;
    return { name, version: key.split("@")[1], matched: 1, total: 1, outcome: "matches" };
  });
  let count = 0;
  dom.window.fetch = async (url) => {
    if (url === el.getAttribute("src"))
      return Response.json({ packages, generatedAt: "2026-12-31", commit: "abc", node: "22" });
    count++;
    return Response.json(sources);
  };
  dom.window.eval(read("components/npm-sample-calls.js"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const root = el.shadowRoot!;
  expect(root.querySelectorAll("tbody tr")).toHaveLength(2);
  dom.window.eval(read("components/npm-package-links.js"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(count).toBe(1);
  expect(root.querySelectorAll(".source-link")).toHaveLength(4);
  expect(root.textContent).toContain("Related project test");
  expect(root.textContent).toContain("Type test");
  expect(root.querySelectorAll(".calls")[0]?.textContent).toBe("1 of 1");
});

it("links each benchmark and helper to its own pinned sources (#10684)", async () => {
  const dom = new JSDOM(read("public/npm-compat.html"), { runScripts: "outside-only" });
  windows.push(dom);
  dom.window.fetch = async () => Response.json(sources);
  dom.window.eval(read("components/npm-package-links.js"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const rows = Array.from(dom.window.document.querySelectorAll("#benchmark-sources li"));
  const names = rows.map((row) => row.querySelector("code")?.textContent);
  expect(names.sort()).toEqual([
    "acorn@8.19.2",
    "esbuild@0.28.2 (helper)",
    "eslint@10.17.0",
    "lodash@4.18.1",
    "marked@18.4.4",
    "path-browserify@1.0.1 (helper)",
    "prettier@3.10.3",
    "react-dom@19.3.1",
    "react@19.3.1",
    "typescript@5.9.3",
    "zod@4.6.7",
  ]);
  for (const row of rows) {
    const [source, types, test] = Array.from(row.querySelectorAll("a"), (a) => a.href);
    expect(source).toMatch(/^https:\/\/github\.com\/[^/]+\/[^/]+\/blob\/[0-9a-f]{40}\//);
    expect(test).toMatch(/^https:\/\/github\.com\//);
    expect(test?.split("/").slice(0, 7)).toEqual(source?.split("/").slice(0, 7));
    expect(types).toMatch(/^https:\/\/unpkg\.com\/.+@\d+\.\d+\.\d+\/.+\.[cm]?ts$/);
    if (row.textContent?.startsWith("typescript@")) expect(test).toMatch(/\/programApi\.ts$/);
    if (row.textContent?.startsWith("zod@")) expect(types).toMatch(/\/index\.d\.ts$/);
  }
});
