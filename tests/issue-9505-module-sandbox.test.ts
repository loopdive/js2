// #9505 — the website's page /demos/module-sandbox/: the committed builds do what the page says.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { startBuild } from "../website/public/demos/module-sandbox/builds.js";
import { isolate } from "./isolate-helpers.js";

const DEMO = resolve(import.meta.dirname, "../website/public/demos/module-sandbox");
const index = JSON.parse(readFileSync(resolve(DEMO, "index.json"), "utf8"));
const start = (build: string): Promise<(name: string, ...numbers: number[]) => number> =>
  startBuild(build, index, async (file: string) => readFileSync(resolve(DEMO, "builds", file)));

const HELD = { paidAccount: 42, visitorIsAdmin: 0, priceAfterwards: 20, reachesNetwork: 0, reportedTotal: 500501 };

describe("#9505 module sandbox", { timeout: 120_000 }, () => {
  it("was built from the sources that the page shows", () => {
    for (const { file, bytes } of index.builds.javascript.files)
      expect(readFileSync(resolve(DEMO, "builds", file)).length, file).toBe(bytes);
  });

  it.each([
    ["separate", HELD],
    ["joined", HELD],
    // The app and the package share the order.
    ["merged", { ...HELD, priceAfterwards: 0 }],
  ])("%s: what the package can do", async (build, expected) => {
    const seen: Record<string, number> = {};
    for (const name of Object.keys(expected)) seen[name] = (await start(build))(name);
    expect(seen).toEqual(expected);
    expect((await start(build))("sum", 2)).toBe(1001000);
  });

  it("shows a loop without a call", () => {
    expect(index.loop).toContain("f64.load");
    expect(index.loop).not.toContain("(call");
  });

  it("reads every kind of accessor in the module that it has times of", async () => {
    const { file, times } = index.accessors;
    const binary = readFileSync(resolve(DEMO, "builds", file));
    const { exports } = (await WebAssembly.instantiate(binary)).instance;
    const reader = await import("../website/public/demos/module-sandbox/accessors/reader.js");
    expect(Object.keys(times)).toEqual(Object.keys(reader));
    for (const loop of Object.keys(times)) {
      const sums = [exports, reader].map((functions) => (functions[loop] as (rounds: number) => number)(2));
      expect(sums, loop).toEqual([1001000, 1001000]);
    }
  });

  it("lists for each separate module what its source imports, and no more", async () => {
    const { parts } = await isolate({
      "app.js": `import { half } from "./half.js"; export function run(x) { return half(x); }`,
      "half.js": `export function half(x) { return x / 2; } export function secret() { return 1; }`,
    });
    const channel = ["begin", "put", "end", "take"].map((name) => `js2-isolate/channel ${name}`);
    const imports = parts.map(({ name, imports }) => [name, imports.map((from) => `${from.module} ${from.name}`)]);
    expect(imports).toEqual([
      ["js2-isolate/channel", []],
      ["half.js", channel],
      ["js2-isolate/bridge", ["half.js export0"]],
      ["app.js", [...channel, "js2-isolate/bridge export0 of half.js"]],
    ]);
  });
});
