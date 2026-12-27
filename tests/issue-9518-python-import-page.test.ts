// #9518 — the website's page /demos/python-import/: the committed builds do what the page says.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { compileMulti } from "../src/index.js";
import { printed, startBuild } from "../website/public/demos/python-import/builds.js";

const DEMO = resolve(import.meta.dirname, "../website/public/demos/python-import");
const index = JSON.parse(readFileSync(resolve(DEMO, "index.json"), "utf8"));
const read = async (file: string) => readFileSync(resolve(DEMO, "builds", file));
const start = (build: string) => startBuild(build, index, read);

describe("#9518 the page on Python imports", () => {
  it.each(["typescript", "python", "linear"])("%s: prints the report", async (build) => {
    const program = await start(build);
    for (const reading of [21.5, 22.1, 19.8, 24, 23.2]) program.add(reading);
    program.report(3);
    expect(printed(program)).toBe(
      "5 readings from 19.8 to 24, spread 4.2\nMean 22.12, standard deviation 1.45\n" +
        "Smoothed: 21.5, 21.8, 21.1, 22.0, 22.3\n",
    );
  });

  it.each(["python", "linear"])("%s: hands Python's errors to TypeScript", async (build) => {
    const program = await start(build);
    program.report(3);
    program.add(1);
    program.report(2.5);
    const lines = printed(program).split("\n");
    expect([lines[0], lines.at(-2)]).toEqual(["ValueError: no readings", "TypeError: smooth(): 'width' has to be int"]);
  });

  it("measures the same calculation in every build", async () => {
    const programs = await Promise.all(["javascript", "typescript", "python", "linear", "inside"].map(start));
    expect(new Set(programs.map((program) => program.measure(2))).size).toBe(1);
  });

  it("shows sources that the compiler still takes", async () => {
    const readText = (file: string) => readFileSync(resolve(import.meta.dirname, "..", file), "utf8");
    const files = {
      "main.ts": readText("scripts/python-import/main.ts"),
      "readings.py": readText("website/playground/programs/python/readings/readings.py"),
    };
    expect((await compileMulti(files, "main.ts", { ir: true })).errors).toEqual([]);
  });
});
