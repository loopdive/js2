// The benchmark page shows the source of each program from the file that is compiled and timed, so the two cannot drift
// apart. These tests pin that the part it cuts out of the file is the one that is measured.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { measuredPart, suiteProgram } from "../website/components/benchmark-programs.js";

const read = (path: string) => readFileSync(join(import.meta.dirname, "..", path), "utf8");
const rows = (file: string) => JSON.parse(read(`benchmarks/results/${file}`));

describe("sources on the benchmark page", () => {
  const generator = read("scripts/generate-playground-benchmark-sidebar.mjs");
  const kernels = rows("playground-benchmark-sidebar.json").map(({ path }: { path: string }) => path);

  it.each(kernels)("shows the timed function of %s without the playground card", (path) => {
    const [, exportName] = new RegExp(`${path}["'][^}]*exportName:\\s*["']([^"']+)["']`).exec(generator)!;
    const source = measuredPart(read(`website/playground/${path}`));
    expect(source).toContain(`function ${exportName}(`);
    expect(source).not.toMatch(/^import |^export function main\(/m);
  });

  const wasmtime = new Set(rows("wasm-host-wasmtime-hot-runtime.json").map(({ name }: { name: string }) => name));

  it.each([...wasmtime])("shows the Wasmtime program %s without its settings", (name) => {
    const source = measuredPart(read(`website/public/benchmarks/competitive/programs/${name}.js`));
    expect(source).toMatch(/^export function run\(/m);
    expect(source).not.toContain("export const benchmark");
  });

  const micro = new Set<string>(rows("latest.json").map(({ name }: { name: string }) => name));
  const files: Record<string, string> = { string: "strings", array: "arrays" };

  it("finds every micro benchmark in the file of its suite", () => {
    expect(micro.size).toBeGreaterThan(20);
    for (const name of micro) {
      const suite = name.split("/")[0];
      const text = read(`benchmarks/suites/${files[suite] ?? suite}.ts`);
      expect(text).toContain(`name: "${name}"`);
      expect(suiteProgram(text, name)).toMatch(/function /);
    }
  });
});
