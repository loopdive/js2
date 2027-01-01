// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { preparedBackendOptions } from "../src/compiler/ir-program-presentation.js";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";
import { recordTruthinessProfile } from "./dogfood/wasmgc-truthiness.js";

const linear = { target: "linear", unsupportedCode: "throw", laneWidth: "open" } as const;
const use = { mode: "use", profile: { schema: "prepared-truthiness-v1", sites: [] } } as const;
const calls = { schema: "prepared-call-targets-v1", sites: [] } as const;

it("preserves single evaluation for a mixed object and AnyValue profile in a direct linear build", async () => {
  const program = {
    files: {
      "main.ts": `
        let count = 0;
        const list: any[] = [undefined, Object.create(null), false, 1, null, "", "truth", {}];
        function select(n: number): any { count++; return list[n]; }
        function inspect(value: any): number { return value ? 1 : 0; }
        export function probe(n: number): number {
          count = 0;
          const hit = inspect(select(n));
          return count * 10 + hit;
        }
      `,
    },
    entry: "main.ts",
  };
  const map = await compilePreparedBenchmark(program, { target: "standalone", truthinessProfiling: { mode: "map" } });
  if (!map.ok) throw Error(JSON.stringify(map));
  const runs = [0, 1].map((n) => (e: WebAssembly.Exports) => {
    for (let i = 0; i < 16; i++) expect((e.probe as CallableFunction)(n)).toBe(10 + n);
  });
  const profile = recordTruthinessProfile(map.binary, runs, "start");
  expect(profile.sites).toContainEqual(
    expect.objectContaining({ samples: 32, ordinarySamples: 16, anyValueSamples: 16 }),
  );

  const build = async (sites?: typeof profile.sites) => {
    const result = await compilePreparedBenchmark(program, {
      ...linear,
      ...(sites && { truthinessProfiling: { mode: "use", profile: { ...profile, sites } } }),
    });
    if (!result.ok) throw Error(result.error);
    return Buffer.from(result.binary);
  };
  const plain = await build();
  const trained = await build(profile.sites);
  const stale = await build(profile.sites.map((row) => ({ ...row, sourceSha256: "0".repeat(64) })));
  expect(stale.equals(plain)).toBe(true);
  expect(trained.equals(plain)).toBe(false);
  expect(trained.length - plain.length).toBeLessThan(80);
  expect(trained.includes("__truth_pgo_")).toBe(false);
  for (const binary of [plain, trained]) {
    const mod = new WebAssembly.Module(Uint8Array.from(binary));
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const e = new WebAssembly.Instance(mod).exports;
    (e.__module_init as CallableFunction | undefined)?.();
    const probe = e.probe as (i: number) => number;
    expect([0, 1, 2, 3, 4, 5, 6, 7].map((i) => probe(i))).toEqual([10, 11, 10, 11, 10, 10, 11, 11]);
  }
}, 120000);

it("keeps truthiness profile use off WASI and rejects linear collection, page imports and call profiles", async () => {
  const subject = { files: { "main.ts": "export const probe = () => 1;" }, entry: "main.ts" };
  for (const options of [
    { target: "wasi", truthinessProfiling: use },
    { truthinessProfiling: { mode: "map" } },
    { truthinessProfiling: use, usesPage: true },
    { truthinessProfiling: use, callTargetProfiling: calls },
  ] as const) {
    expect(await compilePreparedBenchmark(subject, { ...linear, ...options })).toMatchObject({
      ok: false,
      stage: "refused",
    });
  }
});

it("limits direct linear profile use even when WASI projects to the standalone runtime", () => {
  const options = { ...linear, truthinessProfiling: use };
  const project = (input: Parameters<typeof preparedBackendOptions>[0]) =>
    preparedBackendOptions(input, "linear", "standalone");
  expect(project(options).mapTruthinessSites).toBe(true);
  for (const invalid of [
    { ...options, environment: "wasi" },
    { ...options, directPage: { batching: false, tag: "div", writes: [] } },
    { ...options, truthinessProfiling: { mode: "map" } },
    { ...options, callTargetProfiling: calls },
  ] as const) {
    expect(project(invalid).mapTruthinessSites).toBeUndefined();
    expect(project(invalid).mapCallTargetSites).toBeUndefined();
  }
});
