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

/** The references of some packages, as the details of a package and the sample-call table embed them. */
async function linksOf(packages: string[], answer: () => Response) {
  const dom = new JSDOM("", { runScripts: "outside-only" });
  windows.push(dom);
  let requests = 0;
  dom.window.fetch = async () => {
    requests++;
    return answer();
  };
  dom.window.eval(read("components/npm-package-links.js"));
  const elements = packages.map((key) => {
    const links = dom.window.document.createElement("npm-package-links");
    links.setAttribute("package-version", key);
    return links;
  });
  dom.window.document.body.append(...elements);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(requests).toBe(1);
  return elements.map((links) => Array.from(links.querySelectorAll<HTMLAnchorElement>(".source-link")));
}

it("links pinned declarations and upstream tests, including scoped packages", async () => {
  const packages = Object.keys(sources);
  const result = await linksOf(packages, () => Response.json(sources));
  for (const [index, [types, test]] of result.entries()) {
    const key = packages[index]!;
    expect(types?.href).toMatch(/^https:\/\/unpkg\.com\/.+@\d+\.\d+\.\d+\/.+\.[cm]?ts$/);
    if (test?.hostname === "unpkg.com") expect(test.href).toMatch(/^https:\/\/unpkg\.com\/.+@\d+\.\d+\.\d+\/test\//);
    else expect(test?.href).toMatch(/^https:\/\/github\.com\/[^/]+\/[^/]+\/blob\/[0-9a-f]{40}\//);
    if (key.startsWith("which@")) expect(types?.textContent).toContain("@types/which@3.");
    if (key.startsWith("@types/node@")) expect(test?.textContent).toContain("approximate");
  }
});

it("shows nothing without matching references", async () => {
  const unsafe = { "acorn@0.0.0": { types: "javascript:alert(1)", test: "https://github.com.invalid/" } };
  for (const answer of [
    () => new Response(null, { status: 404 }),
    () => Response.json(sources),
    () => Response.json(unsafe),
  ])
    expect(await linksOf(["acorn@0.0.0"], answer)).toEqual([[]]);
  expect(read("public/npm-compat.html")).toContain('<a href="./npm-package-links.json">');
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
