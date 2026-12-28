// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#10248) The section "Code from eval" of the benchmark page: its measurement by hand, as rows of the page.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { measureColdFiles } from "../benchmarks/cold/measure.mjs";
import { SERIES, TARGETS } from "../website/components/benchmark-speed-data.js";

const read = (path: string) => readFileSync(join(import.meta.dirname, "..", "website/public/benchmarks", path), "utf8");
const published = JSON.parse(read("results/runtime-eval.json"));

describe("code from eval on the benchmark page", () => {
  it("has a known text and one of run time, each measured for every target", () => {
    const rows: { program: string; build: string; warm: number; cold: number; size: string }[] =
      SERIES.eval.rows(published);
    const builds = Object.values(TARGETS).map(({ label }) => label);
    expect(rows.map(({ program, build }) => [program, build])).toEqual(
      ["known", "run-time"].flatMap((program) => builds.map((build) => [program, build])),
    );
    for (const { warm, cold, size } of rows) {
      expect(warm).toBeGreaterThan(0);
      expect(cold).toBeGreaterThan(0);
      expect(size).toMatch(/^\d+(\.\d)? (kB|MB)$/);
    }
  });

  it("names the day of the measurement", () => {
    const day = new Date(published.generatedAt).toLocaleDateString("en-GB", { dateStyle: "long", timeZone: "UTC" });
    expect(read("performance.html")).toContain(`were measured on ${day}`);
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
