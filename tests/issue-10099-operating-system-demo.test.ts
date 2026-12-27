// #10099 — the website's page /demos/operating-system/: its programs run linked and optimized, another build goes on where
// the one before was, and what it refuses.
import { describe, expect, it } from "vitest";

import { Disk } from "../website/demos/operating-system/disk.js";
import { unitsOf } from "../website/demos/operating-system/linker.js";
import { Process } from "../website/demos/operating-system/process.js";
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

it("goes on with its picture where the build before was", async () => {
  const counter = (sign: string) => ({
    "bin/c.js": `export function frame(n = 0) { return { next: n + 1, screen: "${sign}" + n }; }`,
  });
  const screens: string[] = [];
  const process = new Process((report) => "screen" in report && screens.push(report.screen));
  const start = await linked(counter("a"), "bin/c.js");
  process.follow({ start, files: {}, grants: {}, args: [], input: "", isWindow: true });
  process.follow({ swap: await joined(counter("b"), "bin/c.js"), version: 1 });
  process.follow({
    swap: await linked({ "bin/c.js": "export function frame() { return 1; }" }, "bin/c.js"),
    version: 2,
  });
  const at = screens.findIndex((screen) => screen.startsWith("b"));
  expect(screens[at]).toBe(`b${at}`);
  expect(screens.length).toBeGreaterThan(1);
});

describe("files that are refused before js2 sees them", () => {
  it.each([
    ['export const main = () => prompt("");', "bin/a.js:1 A program here cannot use prompt"],
    ['export const main = () => globalThis["prompt"];', 'bin/a.js:1 A program here cannot use "prompt"'],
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
