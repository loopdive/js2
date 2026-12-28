// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#10248, #10298) The section "Code from eval" of the benchmark page: its measurement by hand, as rows of the page.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { measureColdFiles } from "../benchmarks/cold/measure.mjs";
import { sideModuleSource, startWithSideModules } from "../benchmarks/side-module.js";
import { compile, type CompileOptions } from "../src/index.js";
import { SERIES, TARGETS } from "../website/components/benchmark-speed-data.js";

const read = (path: string) => readFileSync(join(import.meta.dirname, "..", "website/public/benchmarks", path), "utf8");
const published = JSON.parse(read("results/runtime-eval.json"));

describe("code from eval on the benchmark page", () => {
  it("has a known text and both ways for one of run time, and the compile time of side modules alone", () => {
    const rows: { program: string; build: string; warm: number; cold: number; size: string; compile?: string }[] =
      SERIES.eval.rows(published);
    const builds = Object.values(TARGETS).map(({ label }) => label);
    const expected = { known: builds, "run-time": builds, "side-module": builds.filter((build) => build !== "Native") };
    expect(rows.map(({ program, build }) => [program, build])).toEqual(
      Object.entries(expected).flatMap(([program, each]) => each.map((build) => [program, build])),
    );
    for (const { program, warm, cold, size, compile } of rows) {
      expect(Boolean(compile)).toBe(program === "side-module");
      expect(warm).toBeGreaterThan(0);
      expect(cold).toBeGreaterThan(0);
      expect(size).toMatch(/^\d+(\.\d)? (kB|MB)$/);
    }
  });

  it("names the day of the measurement", () => {
    const day = new Date(published.generatedAt).toLocaleDateString("en-GB", { dateStyle: "long", timeZone: "UTC" });
    expect(read("performance.html")).toContain(`were measured on ${day}`);
  });

  it("links a text that the program hands to its host as a module, once", async () => {
    const moduleOf = async (source: string, options: CompileOptions) => {
      const built = await compile(source, { fileName: "text.ts", target: "standalone", ...options });
      if (!built.success) throw new Error(built.errors[0]!.message);
      return new WebAssembly.Module(built.binary as BufferSource);
    };
    const [program, sideModule] = await Promise.all([
      moduleOf("export function run(n: number): number { return Number(prompt(n + ' * 7')); }", { platform: "web" }),
      moduleOf(sideModuleSource("6 * 7"), {}),
    ]);
    const texts: string[] = [];
    const { exports } = startWithSideModules(program, (text) => {
      texts.push(text);
      return sideModule;
    });
    const run = exports.run as (n: number) => number;
    expect([run(6), run(6)]).toEqual([42, 42]);
    expect(texts).toEqual(["6 * 7"]);
  });

  it("gives a module the clock that QuickJS asks for", async () => {
    const folder = mkdtempSync(join(tmpdir(), "js2-cold-clock-"));
    try {
      // (module (import "env" "__date_now" (func (result f64))) (export "run" (func 0)))
      const text =
        "\0asm\x01\0\0\0\x01\x05\x01\x60\0\x01\x7c\x02\x12\x01\x03env\x0a__date_now\0\0\x07\x07\x01\x03run\0\0";
      const file = join(folder, "clock.wasm");
      writeFileSync(file, Buffer.from(text, "latin1"));
      expect(await measureColdFiles([{ kind: "wasm", file }], { entry: "run" }, 1)).toEqual([expect.any(Number)]);
    } finally {
      rmSync(folder, { recursive: true });
    }
  });
});
