// #10099 — the website's page /demos/operating-system/: its programs run linked and optimized, another build goes on where
// the one before was, and what it refuses.
import { describe, expect, it, vi } from "vitest";

import { Disk } from "../website/demos/operating-system/disk.js";
import { unitsOf } from "../website/demos/operating-system/linker.js";
import type { Grants } from "../website/demos/operating-system/permissions.js";
import { Process, type Report } from "../website/demos/operating-system/process.js";
import { parseLine } from "../website/demos/operating-system/shell.js";
import { shippedPage } from "../website/demos/operating-system/shipping.js";
import { answerOf, joined, linked, reportsOf } from "./helpers/operating-system-demo.js";

it("runs a program of a TypeScript, a JavaScript and a Python file, linked and as one module", async () => {
  const given = await Disk.open(() => {});
  for (const build of [linked, joined])
    expect(answerOf(reportsOf(await build(given.files, "bin/prices.ts"), given))).toBe(
      "4 items, 16.50 in all, 4.13 on average\n",
    );
});

it("goes on where the build before was, also after an error", async () => {
  const files = (code: string) => ({ "bin/c.js": `import { now } from "system"; ${code}` });
  const counter = (sign: string) =>
    files(`export function frame(n = 0) { now(); return { next: n + 1, screen: "${sign}" + n }; }`);
  const start = await linked(counter("a"), "bin/c.js");
  const better = await joined(counter("b"), "bin/c.js");
  const broken = await linked(files('throw new Error("no"); export function frame() {}'), "bin/c.js");

  const reports: Report[] = [];
  const process = new Process((report) => reports.push(report));
  const allowed: Grants = { "bin/c.js": ["time"] };
  const screens = () => reports.flatMap((report) => ("screen" in report ? [report.screen] : []));
  const nextScreen = () => vi.waitFor(() => expect(reports.at(-1)).toHaveProperty("screen"), { timeout: 10_000 });

  process.follow({ start, files: {}, grants: allowed, args: [], input: "", isWindow: true });
  process.follow({ swap: better, version: 1 });
  process.follow({ swap: broken, version: 2 });
  const error = "Error: The code outside of functions in bin/c.js threw an error";
  expect(reports.slice(-3)).toEqual([expect.objectContaining({ screen: "b1" }), { swapped: 1 }, { swapped: 2, error }]);
  await nextScreen();

  process.follow({ grants: {} });
  await vi.waitFor(() => expect(reports.at(-1)).toHaveProperty("error"), { timeout: 10_000 });
  process.follow({ grants: allowed });
  await nextScreen();
  expect(screens().map((screen) => Number(screen.slice(1)))).toEqual(screens().map((_, index) => index));
  process.follow({ grants: {} });
});

it("starts files in the order of JavaScript", () => {
  const files = {
    "bin/a.js":
      'import { b } from "../lib/b.js"; import { c } from "../lib/c.js"; export const main = () => b() + c();',
    "lib/b.js": 'import { c } from "./c.js"; export const b = () => c();',
    "lib/c.js": "export const c = () => 1;",
  };
  expect(unitsOf(files, "bin/a.js").map(({ path }) => path)).toEqual(["bin/a.js", "lib/b.js", "lib/c.js"]);
});

describe("files that are refused before js2 sees them", () => {
  it.each([
    ['export const main = () => prompt("");', "bin/a.js:1 A program here cannot use prompt"],
    ['export const main = () => globalThis["pro" + "mpt"];', "bin/a.js:1 A program here cannot use globalThis"],
    ["export const main = () => window;", "bin/a.js:1 A program here cannot use window"],
    ["export async function main() {}", "bin/a.js: main is an exported async or generator function"],
    ["\nexport const main = () => eval('1');", "bin/a.js:2 A program here cannot use eval"],
    ["export const main = () => import('./b.js');", "bin/a.js:1 A program here cannot use import"],
    ["export const main = () => import.meta.url;", "bin/a.js:1 A program here cannot use import.meta"],
    ["export function main( {", "bin/a.js:1 "],
    ['import * as all from "system";', "bin/a.js:1 Import functions by their names"],
    ['import { shell } from "system"; export const main = () => shell();', ""],
  ])("%s", async (source, message) => {
    const files = { "bin/a.js": source };
    if (message) expect(() => unitsOf(files, "bin/a.js")).toThrow(message);
    else await expect(linked(files, "bin/a.js")).rejects.toThrow();
  });
});

it("reads command lines", () => {
  expect(parseLine('cat "a b" | words > home/x')).toEqual({
    stages: [
      { name: "cat", args: ["a b"] },
      { name: "words", args: [] },
    ],
    target: "home/x",
  });
  expect(() => parseLine("ls |")).toThrow("a program is missing");
  expect(() => parseLine("ls >")).toThrow("after > comes one file");
});

it("ships a page that no text of the program can end early", () => {
  const files = { "home/x": "</script><script>alert(1)</script>" };
  const page = shippedPage({
    root: "a",
    bytes: new Uint8Array(3),
    paths: [],
    isWindow: false,
    files,
    grants: {},
    worker: "",
  });
  expect(page.match(/<\/script>/g)).toHaveLength(1);
});
