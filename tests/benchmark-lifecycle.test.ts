// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { execFileSync } from "node:child_process";

import { afterEach, describe, expect, it } from "vitest";

import { JAVASCRIPT_LANE, laneRows, COMPILED_LANES } from "../scripts/lib/acorn-benchmark.mjs";
import { useMeasuredBenchmarks } from "../scripts/benchmark-site-measurements.mjs";
import { buildHistory } from "../benchmarks/report.js";
import {
  landingAuxiliaryRuntimeSource,
  normalizeBatchedRuntimeSamples,
} from "../scripts/lib/landing-runtime-timing.mjs";
import {
  BENCHMARK_ARTIFACT_FILES,
  BENCHMARK_PROVENANCE,
  compareSnapshots,
  packageSnapshot,
  publishedAt,
  runCli,
  validateInternalHistory,
  validateInternalSuite,
  validateSnapshot,
} from "../scripts/benchmark-lifecycle.mjs";

const SOURCE_SHA = "0123456789abcdef0123456789abcdef01234567";
const TOOL_VERSIONS = {
  node: "v25.7.0",
  platform: "linux",
  arch: "x64",
  pnpm: "10.30.2",
  git: "git version 2.50.0",
  typescript: "5.7.3",
  binaryen: "125.0.0",
  esbuild: "0.25.12",
  wasmtime: "wasmtime 46.0.1",
  rustc: "rustc 1.94.1",
  cargo: "cargo 1.94.1",
  javy: "javy 8.1.1",
  componentizeJs: "0.20.0",
};

const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function temporaryRoot(prefix: string): string {
  const root = mkdtempSync(resolve(tmpdir(), prefix));
  temporaryRoots.push(root);
  return root;
}

function write(path: string, value: string | Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, value);
}

function writeJson(path: string, value: unknown): void {
  write(path, `${JSON.stringify(value, null, 2)}\n`);
}

function sizeRow(overrides: Record<string, unknown> = {}) {
  return {
    name: "bench",
    label: "benchmark",
    compilerPath: "prepared-ir",
    wasmOptimized: true,
    wasmOptimizeLevel: 4,
    jsSizeRaw: 1_000,
    jsSizeGzip: 500,
    wasmSizeRaw: 1_000,
    wasmSizeGzip: 500,
    hostJsGzip: 0,
    wasmTotalGzip: 500,
    jsParseMs: 10,
    wasmCompileMs: 10,
    hostJsParseMs: 0,
    wasmTotalMs: 10,
    ...overrides,
  };
}

function fixtureRoot(): string {
  const root = temporaryRoot("benchmark-lifecycle-source-");
  const results = resolve(root, "benchmarks/results");

  writeJson(resolve(results, "latest.json"), [
    { name: "internal", strategy: "js", medianMs: 100 },
    { name: "internal", strategy: "gc-native", compilerPath: "prepared-ir", medianMs: 100 },
  ]);
  write(resolve(results, "latest.md"), "# synthetic benchmark\n");
  writeJson(resolve(results, "history.json"), []);
  writeJson(resolve(results, "octane.json"), {
    generatedAt: "2026-07-29T12:00:00.000Z",
    js2Commit: SOURCE_SHA,
    compilerPath: "prepared-ir",
    programs: [
      { bench: "richards", name: "Richards", wasmUs: 100, jsUs: 50, coldWasmUs: 900, coldJsUs: 300 },
      { bench: "zlib", name: "zlib", target: "linear", error: "RuntimeError: unreachable" },
      { bench: "zlib", name: "zlib", target: "native", error: "RuntimeError: unreachable" },
    ],
  });
  cpSync(
    resolve(import.meta.dirname, "../benchmarks/results/applications.json"),
    resolve(results, "applications.json"),
  );
  writeJson(resolve(results, "playground-benchmark-sidebar.json"), [
    { path: "examples/bench.ts", mode: "warm", compilerPath: "prepared-ir", wasmUs: 100, jsUs: 200 },
  ]);
  writeJson(resolve(results, "playground-benchmark-sidebar-no-jit.json"), [
    { path: "examples/bench.ts", mode: "no-jit", compilerPath: "prepared-ir", wasmUs: 100, jsUs: 200 },
  ]);
  writeJson(resolve(results, "size-benchmarks.json"), {
    timestamp: "2026-07-29T12:00:00.000Z",
    howItWorks: { sample: sizeRow({ name: "sample" }) },
    benchmarks: [sizeRow()],
  });
  writeJson(resolve(results, "loadtime-benchmarks.json"), {
    timestamp: "2026-07-29T12:00:00.000Z",
    benchmarks: [
      {
        name: "bench",
        label: "benchmark",
        path: "examples/bench.ts",
        exportName: "bench_bench",
        jsUrl: "loadtime/bench.mjs",
        wasmUrl: "loadtime/bench.wasm",
        compilerPath: "prepared-ir",
        wasmOptimized: true,
        wasmOptimizeLevel: 4,
      },
    ],
  });
  writeJson(resolve(results, "wasm-host-wasmtime-hot-runtime.json"), [
    {
      name: "bench",
      scenario: "cold",
      compilerPath: "prepared-ir",
      wasmUs: 100,
      linearUs: 90,
      jsUs: 200,
      javyUs: 1_100,
      starlingMonkeyUs: 950,
      auxiliaryMeasurement: "measured-current-run",
      lanesProvenance:
        "cold javyUs/starlingMonkeyUs measured by scripts/generate-wasmtime-hot-runtime.mjs with benchmark host",
    },
    {
      name: "bench",
      scenario: "warm",
      compilerPath: "prepared-ir",
      wasmUs: 100,
      linearUs: 90,
      jsUs: 200,
      javyUs: 1_000,
      starlingMonkeyUs: 900,
      auxiliaryMeasurement: "measured-current-run",
      lanesProvenance:
        "warm javyUs/starlingMonkeyUs measured by scripts/generate-wasmtime-hot-runtime.mjs with benchmark host",
      auxiliaryWarmWrapper: "fixed-runtime-arg-single-entry-batch-no-return-wit",
      auxiliaryWarmBatchIterations: 8,
      javyWarmMode: "rust-wasmtime-fresh-dynamic-plugin-instance-single-entry-batch",
      starlingMonkeyWarmMode: "rust-wasmtime-fresh-component-instance-single-entry-batch",
    },
  ]);
  writeJson(resolve(results, "wasm-host-wasmtime-module-size-per-test.json"), [
    { name: "AOT compiled", path: "bench", value: 1_000, label: "1.0 kB", jsUs: 500 },
    { name: "Linear memory", path: "bench", value: 2_000, label: "2.0 kB", jsUs: 500 },
    { name: "Interpreter", path: "bench", value: 3_000, label: "3.0 kB", jsUs: 500 },
    { name: "Engine", path: "bench", value: 15_000_000, label: "15.0 MB", jsUs: 500 },
  ]);

  const lane = { times: { start: 1, first: 50, warm: 10 } };
  writeJson(resolve(results, "acorn-benchmark.json"), {
    benchmarks: [JAVASCRIPT_LANE, ...COMPILED_LANES.map(({ name }) => name)].flatMap((name) =>
      laneRows(name, lane, lane),
    ),
  });

  write(resolve(results, "loadtime/bench.mjs"), new Uint8Array(1_000).fill(1));
  write(resolve(results, "loadtime/bench.wasm"), new Uint8Array(1_000).fill(2));
  write(resolve(results, "loadtime/runtime.js"), new Uint8Array(1_000).fill(3));
  write(resolve(results, "loadtime/binaryen.js"), new Uint8Array(1_000).fill(4));
  return root;
}

function packageFixture(root: string): string {
  const snapshot = temporaryRoot("benchmark-lifecycle-snapshot-");
  packageSnapshot({
    root,
    output: snapshot,
    sourceSha: SOURCE_SHA,
    generatedAt: "2026-07-29T12:00:00.000Z",
    toolVersions: TOOL_VERSIONS,
    allowNonGitRoot: true,
  });
  return snapshot;
}

function mutateJson(path: string, mutate: (document: any) => void): void {
  const document = JSON.parse(readFileSync(path, "utf8"));
  mutate(document);
  writeJson(path, document);
}

describe("benchmark snapshots on Pages", () => {
  const trigger = "a".repeat(40);
  const run = {
    id: 45,
    run_attempt: 2,
    path: ".github/workflows/benchmark-refresh.yml",
    head_repository: { full_name: "loopdive/js2" },
    head_branch: "main",
    event: "push",
    conclusion: "success",
    head_sha: trigger,
    updated_at: "2026-07-29T13:00:00Z",
  };
  const main = new Set([trigger, SOURCE_SHA]);
  const manifest = "benchmarks/results/benchmark-manifest.json";
  const acorn = "benchmarks/results/acorn-benchmark.json";

  function download(snapshot: string) {
    return (args: string[]) => {
      if (args[0] === "api") return JSON.stringify({ workflow_runs: [run] });
      expect(args).toContain("benchmark-candidate-45-2");
      cpSync(snapshot, resolve(args[args.indexOf("--dir") + 1]!, "candidate-snapshot"), { recursive: true });
      return "";
    };
  }

  it("uses the complete newer snapshot on each deploy and leaves unrelated results alone", () => {
    const root = fixtureRoot();
    const snapshot = packageFixture(root);
    const gh = download(snapshot);
    writeJson(resolve(root, manifest), { generatedAt: "2026-07-28T00:00:00Z" });
    write(resolve(root, acorn), "old");
    write(resolve(root, "benchmarks/results/loadtime/obsolete.wasm"), "old");
    write(resolve(root, "benchmarks/results/npm-compat.json"), "npm");
    expect(useMeasuredBenchmarks({ root, main, gh })).toBe(SOURCE_SHA);
    expect(readFileSync(resolve(root, acorn))).toEqual(readFileSync(resolve(snapshot, acorn)));
    expect(existsSync(resolve(root, "benchmarks/results/loadtime/obsolete.wasm"))).toBe(false);
    expect(readFileSync(resolve(root, "benchmarks/results/npm-compat.json"), "utf8")).toBe("npm");
    expect(useMeasuredBenchmarks({ root, main, gh })).toBeUndefined();
  });

  it("keeps the committed files while the newest run has an older set of files", () => {
    const root = fixtureRoot();
    const snapshot = packageFixture(root);
    mutateJson(resolve(snapshot, manifest), (document) => (document.schemaVersion -= 1));
    writeJson(resolve(root, manifest), { generatedAt: "2026-07-28T00:00:00Z" });
    write(resolve(root, acorn), "committed");
    expect(useMeasuredBenchmarks({ root, main, gh: download(snapshot) })).toBeUndefined();
    expect(readFileSync(resolve(root, acorn), "utf8")).toBe("committed");
  });

  it("keeps a newer committed snapshot even if the workflow finished later", () => {
    const root = fixtureRoot();
    const gh = download(packageFixture(root));
    writeJson(resolve(root, manifest), { generatedAt: "2026-07-29T12:15:00Z" });
    write(resolve(root, acorn), "newer");
    expect(useMeasuredBenchmarks({ root, main, gh })).toBeUndefined();
    expect(readFileSync(resolve(root, acorn), "utf8")).toBe("newer");
  });

  it("ignores failed runs, fork runs and triggers off main", () => {
    const root = fixtureRoot();
    const runs = [
      { ...run, conclusion: "failure" },
      { ...run, head_repository: { full_name: "elsewhere/js2" } },
      { ...run, head_sha: "b".repeat(40) },
      { ...run, event: "pull_request" },
    ];
    const gh = (args: string[]) => {
      if (args[0] !== "api") throw new Error("unexpected download");
      return JSON.stringify({ workflow_runs: runs });
    };
    expect(useMeasuredBenchmarks({ root, main, gh })).toBeUndefined();
  });

  it("stops a deploy on an interrupted download instead of publishing stale or partial data", () => {
    const root = fixtureRoot();
    const gh = (args: string[]) => {
      if (args[0] === "api") return JSON.stringify({ workflow_runs: [run] });
      write(resolve(args[args.indexOf("--dir") + 1]!, "candidate-snapshot", acorn), "partial");
      throw new Error("connection interrupted");
    };
    write(resolve(root, acorn), "old");
    expect(() => useMeasuredBenchmarks({ root, main, gh })).toThrow("connection interrupted");
    expect(readFileSync(resolve(root, acorn), "utf8")).toBe("old");
  });

  it("refuses off-main sources and tampering before changing any files", () => {
    const root = fixtureRoot();
    const snapshot = packageFixture(root);
    const gh = download(snapshot);
    write(resolve(root, acorn), "old");
    expect(() => useMeasuredBenchmarks({ root, main: new Set([trigger]), gh })).toThrow(/outside/);
    write(resolve(snapshot, "benchmarks/results/latest.md"), "changed");
    expect(() => useMeasuredBenchmarks({ root, main, gh })).toThrow(/integrity mismatch/);
    expect(readFileSync(resolve(root, acorn), "utf8")).toBe("old");
  });
});

describe("benchmark artifact lifecycle", () => {
  it("merges sparse timestamp files into history without dropping or duplicating committed points", () => {
    const results = temporaryRoot("benchmark-history-");
    writeJson(resolve(results, "history.json"), [
      { timestamp: "2026-04-01T10:00:00.000Z", benchmarks: { preserved: { js: 1 } } },
      { timestamp: "2026-04-05T19:23:21.684Z", benchmarks: { stale: { js: 2 } } },
      { timestamp: "2026-04-05T19:23:21.684Z", benchmarks: { duplicate: { js: 3 } } },
    ]);
    writeJson(resolve(results, "2026-04-05T19-23-21-684Z.json"), [{ name: "refreshed", strategy: "js", medianMs: 4 }]);

    buildHistory(results);

    const history = JSON.parse(readFileSync(resolve(results, "history.json"), "utf8"));
    expect(history).toEqual([
      { timestamp: "2026-04-01T10:00:00.000Z", benchmarks: { preserved: { js: 1 } } },
      { timestamp: "2026-04-05T19:23:21.684Z", benchmarks: { refreshed: { js: 4 } } },
    ]);
  });

  it("packages the complete fresh artifact set with hashes and honest provenance", () => {
    const snapshot = packageFixture(fixtureRoot());
    const manifest = validateSnapshot(snapshot, SOURCE_SHA);

    expect(manifest.sourceSha).toBe(SOURCE_SHA);
    expect(manifest.schemaVersion).toBe(3);
    expect(manifest.generatedAt).toBe("2026-07-29T12:00:00.000Z");
    expect(manifest.toolVersions).toEqual(TOOL_VERSIONS);
    expect(manifest.provenance).toEqual(BENCHMARK_PROVENANCE);
    expect(manifest.provenance.carriedForwardMeasurements).toContainEqual(
      expect.stringContaining("Javy and StarlingMonkey"),
    );
    expect(manifest.provenance.unsupportedArtifacts.map((row: { path: string }) => row.path)).toEqual([
      "benchmarks/results/wasm-host-wasmtime-module-size.json",
    ]);
    expect(manifest.artifacts.map((row: { path: string }) => row.path)).toEqual(
      expect.arrayContaining([
        ...BENCHMARK_ARTIFACT_FILES,
        "benchmarks/results/loadtime/bench.mjs",
        "benchmarks/results/loadtime/bench.wasm",
        "benchmarks/results/loadtime/runtime.js",
        "benchmarks/results/loadtime/binaryen.js",
      ]),
    );
    expect(manifest.artifacts.every((row: { sha256: string }) => /^[0-9a-f]{64}$/.test(row.sha256))).toBe(true);
    expect(
      manifest.artifacts.some(
        (row: { path: string }) => row.path === "benchmarks/results/wasm-host-wasmtime-module-size.json",
      ),
    ).toBe(false);
    expect(
      manifest.artifacts.some(
        (row: { path: string }) => row.path === "benchmarks/results/wasm-host-wasmtime-module-size-per-test.json",
      ),
    ).toBe(true);

    const manifestPath = resolve(snapshot, "benchmarks/results/benchmark-manifest.json");
    const validManifestText = readFileSync(manifestPath, "utf8");
    const unavailableToolManifest = JSON.parse(validManifestText);
    unavailableToolManifest.toolVersions.javy = "unavailable";
    writeJson(manifestPath, unavailableToolManifest);
    expect(() => validateSnapshot(snapshot)).toThrow(/missing tool version: javy/);
    write(manifestPath, validManifestText);

    write(resolve(snapshot, "benchmarks/results/loadtime/bench.wasm"), new Uint8Array([0]));
    expect(() => validateSnapshot(snapshot)).toThrow(/integrity mismatch/);
  });

  it("measures auxiliary lanes when selected and supports explicit unchanged-input carry mode", () => {
    const generator = readFileSync(
      resolve(import.meta.dirname, "../scripts/generate-wasmtime-hot-runtime.mjs"),
      "utf8",
    );
    const wrapper = landingAuxiliaryRuntimeSource(
      "export const benchmark = { runtimeArg: 4 };\nexport function run(n) { return n + 1; }\n",
      4,
      8,
    );

    expect(wrapper).toContain("function __benchRun");
    expect(wrapper).toContain("__benchIteration < 8");
    expect(wrapper).toContain("__benchRun(4)");
    expect(normalizeBatchedRuntimeSamples([80, 120], 8)).toEqual([10, 15]);
    expect(generator).toContain("javy warm (single-entry batch");
    expect(generator).toContain("starlingmonkey warm (single-entry batch");
    expect(generator).toContain('AUXILIARY_MODE === "measure"');
    expect(generator).toContain("Carrying forward unchanged Javy and StarlingMonkey controls");
    expect(generator).not.toContain("landingWasmtimeReusedInstanceSamples");
    expect(generator).not.toContain("JAVY_WARM_NUMBERS_MS");
    expect(generator).not.toContain("STARLINGMONKEY_WARM_NUMBERS_MS");
  });

  it("keeps recursive Fibonacci numerically typed for strict IR compilation", () => {
    const source = readFileSync(
      resolve(import.meta.dirname, "../website/public/benchmarks/competitive/programs/fib-recursive.js"),
      "utf8",
    );

    expect(source).toContain("/** @param {number} n @returns {number} */\nfunction fib(n)");
  });

  it("rejects an Octane program with neither figures nor an error", () => {
    const root = fixtureRoot();
    mutateJson(resolve(root, "benchmarks/results/octane.json"), (document) => {
      document.programs[0].coldWasmUs = undefined;
    });
    expect(() => packageFixture(root)).toThrow(/programs\[0\]\.coldWasmUs/);
  });

  it("rejects two Octane rows of one program and target, whether they name WasmGC or not", () => {
    const root = fixtureRoot();
    mutateJson(resolve(root, "benchmarks/results/octane.json"), ({ programs }) => {
      programs.push({ ...programs[0], target: "standalone" });
    });
    expect(() => packageFixture(root)).toThrow(/Richards \(standalone\)/);
  });

  it("rejects an Octane history that is out of order or has no figures", () => {
    const run = (day: number, wasmUs = 100) => ({
      generatedAt: `2026-07-${day}T12:00:00.000Z`,
      js2Commit: SOURCE_SHA,
      programs: [{ name: "Richards", wasmUs, jsUs: 50 }],
    });
    const packageWith = (history: object[]) => () => {
      const root = fixtureRoot();
      mutateJson(resolve(root, "benchmarks/results/octane.json"), (document) => Object.assign(document, { history }));
      return packageFixture(root);
    };
    expect(packageWith([run(27), run(28)])).not.toThrow();
    expect(packageWith([run(28), run(27)])).toThrow(/history\[1\] is out of timestamp order/);
    expect(packageWith([run(30)])).toThrow(/history\[0\] is out of timestamp order/);
    expect(packageWith([run(28, 0)])).toThrow(/history\[0\]\.programs\[0\]\.wasmUs/);
  });

  it("accepts an application report from before the list of programs changed, and no row without an answer", () => {
    const root = fixtureRoot();
    const report = resolve(root, "benchmarks/results/applications.json");
    mutateJson(report, (document) => document.rows.push({ name: "gone", target: "node", status: "failed" }));
    expect(() => packageFixture(root)).not.toThrow();
    mutateJson(report, (document) => document.rows.push({ name: "gone", target: "linear" }));
    expect(() => packageFixture(root)).toThrow(/status must be a string/);
  });

  it("gives a published set no age while a file is missing, so that a new series is published at once", () => {
    const root = fixtureRoot();
    write(
      resolve(root, "benchmarks/results/benchmark-manifest.json"),
      JSON.stringify({ generatedAt: "2026-12-25T12:22:02.000Z" }),
    );
    expect(publishedAt(root)).toBe("2026-12-25T12:22:02.000Z");
    rmSync(resolve(root, "benchmarks/results/octane.json"));
    expect(publishedAt(root)).toBe("");
  });

  it("rejects missing, stale, and unsafe compiled loadtime asset sets", () => {
    const missing = fixtureRoot();
    mutateJson(resolve(missing, "benchmarks/results/loadtime-benchmarks.json"), (document) => {
      document.benchmarks[0].wasmUrl = "loadtime/missing.wasm";
    });
    expect(() => packageFixture(missing)).toThrow(/Missing benchmark artifact/);

    const stale = fixtureRoot();
    write(resolve(stale, "benchmarks/results/loadtime/stale.wasm"), new Uint8Array([0]));
    expect(() => packageFixture(stale)).toThrow(/incomplete or stale/);

    const unsafe = fixtureRoot();
    mutateJson(resolve(unsafe, "benchmarks/results/loadtime-benchmarks.json"), (document) => {
      document.benchmarks[0].jsUrl = "loadtime/../escape.mjs";
    });
    expect(() => packageFixture(unsafe)).toThrow(/safe loadtime/);
  });

  it("refuses to claim a source SHA for a non-Git root outside synthetic-fixture mode", () => {
    expect(() =>
      packageSnapshot({
        root: fixtureRoot(),
        output: temporaryRoot("benchmark-lifecycle-untrusted-source-"),
        sourceSha: SOURCE_SHA,
        generatedAt: "2026-07-29T12:00:00.000Z",
        toolVersions: TOOL_VERSIONS,
      }),
    ).toThrow(/not a Git checkout/);
  });

  it("does not leak a Git hook's repository environment into synthetic fixture roots", () => {
    const previousGitDir = process.env.GIT_DIR;
    process.env.GIT_DIR = execFileSync("git", ["rev-parse", "--absolute-git-dir"], {
      cwd: resolve(import.meta.dirname, ".."),
      encoding: "utf8",
    }).trim();
    try {
      expect(() => packageFixture(fixtureRoot())).not.toThrow();
    } finally {
      if (previousGitDir === undefined) Reflect.deleteProperty(process.env, "GIT_DIR");
      else process.env.GIT_DIR = previousGitDir;
    }
  });

  it("requires every displayed module-size lane for each program", () => {
    const incomplete = fixtureRoot();
    mutateJson(resolve(incomplete, "benchmarks/results/wasm-host-wasmtime-module-size-per-test.json"), (document) =>
      document.splice(2, 1),
    );
    expect(() => packageFixture(incomplete)).toThrow(/all displayed lanes/);
  });

  it.each([
    {
      label: "playground-warm",
      file: "playground-benchmark-sidebar.json",
      mutate(document: any) {
        document[0].wasmUs = 150;
        document[0].jsUs = 180;
      },
    },
    {
      label: "playground-no-jit",
      file: "playground-benchmark-sidebar-no-jit.json",
      mutate(document: any) {
        document[0].wasmUs = 150;
        document[0].jsUs = 180;
      },
    },
    {
      label: "wasmtime-hot",
      file: "wasm-host-wasmtime-hot-runtime.json",
      mutate(document: any) {
        document[1].wasmUs = 150;
        document[1].jsUs = 180;
      },
    },
    {
      label: "internal",
      file: "latest.json",
      mutate(document: any) {
        document[0].medianMs = 90;
        document[1].medianMs = 150;
      },
    },
  ])("detects substantial $label primary runtime regressions", ({ label, file, mutate }) => {
    const baseline = packageFixture(fixtureRoot());
    const candidateRoot = fixtureRoot();
    mutateJson(resolve(candidateRoot, "benchmarks/results", file), mutate);
    const report = compareSnapshots(baseline, packageFixture(candidateRoot));
    expect(report.regressions).toContainEqual(expect.stringContaining(label));
  });

  it("compares deterministic size, loadtime timing, and compiled loadtime asset growth", () => {
    const baseline = packageFixture(fixtureRoot());
    const candidateRoot = fixtureRoot();
    mutateJson(resolve(candidateRoot, "benchmarks/results/size-benchmarks.json"), (document) => {
      document.benchmarks[0].wasmSizeRaw = 1_300;
      document.benchmarks[0].wasmTotalMs = 31;
      document.benchmarks[0].wasmCompileMs = 15;
      document.benchmarks[0].jsParseMs = 8;
    });
    mutateJson(
      resolve(candidateRoot, "benchmarks/results/wasm-host-wasmtime-module-size-per-test.json"),
      (document) => {
        document[0].value = 1_300;
      },
    );
    write(resolve(candidateRoot, "benchmarks/results/loadtime/bench.wasm"), new Uint8Array(1_300).fill(2));

    const report = compareSnapshots(baseline, packageFixture(candidateRoot));
    expect(report.regressions).toContainEqual(expect.stringContaining("size benchmarks/bench:wasmSizeRaw"));
    expect(report.regressions).toContainEqual(expect.stringContaining("loadtime benchmarks/bench"));
    expect(report.regressions).toContainEqual(expect.stringContaining("loadtime-asset"));
    expect(report.regressions).toContainEqual(expect.stringContaining("wasmtime-module-size bench:AOT compiled"));
    expect(report.notes).toContainEqual(expect.stringContaining("compile-only benchmarks/bench"));
  });

  it("uses paired JS controls and keeps change-scoped auxiliary runtimes as controls", () => {
    const baseline = packageFixture(fixtureRoot());
    const candidateRoot = fixtureRoot();
    mutateJson(resolve(candidateRoot, "benchmarks/results/playground-benchmark-sidebar.json"), (document) => {
      document[0].wasmUs = 115;
      document[0].jsUs = 190;
    });
    mutateJson(resolve(candidateRoot, "benchmarks/results/wasm-host-wasmtime-hot-runtime.json"), (document) => {
      document[1].javyUs = 100_000;
      document[1].starlingMonkeyUs = 100_000;
    });

    const report = compareSnapshots(baseline, packageFixture(candidateRoot));
    expect(report.regressions).toHaveLength(0);
    expect(report.informational).toContainEqual(expect.stringContaining("change-scoped comparison controls"));
  });

  it("keeps unbatched sub-millisecond internal timings informational", () => {
    const baselineRoot = fixtureRoot();
    mutateJson(resolve(baselineRoot, "benchmarks/results/latest.json"), (document) => {
      document[0].medianMs = 0.01;
      document[1].medianMs = 0.01;
    });
    const candidateRoot = fixtureRoot();
    mutateJson(resolve(candidateRoot, "benchmarks/results/latest.json"), (document) => {
      document[0].medianMs = 0.01;
      document[1].medianMs = 0.02;
    });

    const report = compareSnapshots(packageFixture(baselineRoot), packageFixture(candidateRoot));
    expect(report.regressions).toHaveLength(0);
    expect(report.notes).toContainEqual(expect.stringContaining("sample span below 1ms"));
  });

  it("keeps unbatched sub-millisecond loadtime timings informational", () => {
    const baselineRoot = fixtureRoot();
    mutateJson(resolve(baselineRoot, "benchmarks/results/size-benchmarks.json"), (document) => {
      Object.assign(document.benchmarks[0], {
        jsParseMs: 0.01,
        wasmCompileMs: 0.01,
        wasmTotalMs: 0.01,
      });
    });
    const candidateRoot = fixtureRoot();
    mutateJson(resolve(candidateRoot, "benchmarks/results/size-benchmarks.json"), (document) => {
      Object.assign(document.benchmarks[0], {
        jsParseMs: 0.01,
        wasmCompileMs: 0.02,
        wasmTotalMs: 0.02,
      });
    });

    const report = compareSnapshots(packageFixture(baselineRoot), packageFixture(candidateRoot));
    expect(report.regressions.filter((row: string) => row.startsWith("loadtime "))).toHaveLength(0);
    expect(report.notes).toContainEqual(expect.stringContaining("loadtime benchmarks/bench: sample span below 1ms"));
  });

  it("accepts honestly carried auxiliary controls and rejects missing source provenance", () => {
    const root = fixtureRoot();
    mutateJson(resolve(root, "benchmarks/results/wasm-host-wasmtime-hot-runtime.json"), (document) => {
      for (const row of document) {
        row.auxiliaryMeasurement = "carried-forward-unchanged-inputs";
        row.auxiliarySourceSha = SOURCE_SHA;
        row.lanesProvenance = `javyUs/starlingMonkeyUs carried forward. Source: ${SOURCE_SHA}.`;
      }
    });
    const snapshot = packageFixture(root);
    expect(validateSnapshot(snapshot).sourceSha).toBe(SOURCE_SHA);
    const carried = JSON.parse(
      readFileSync(resolve(snapshot, "benchmarks/results/wasm-host-wasmtime-hot-runtime.json"), "utf8"),
    );
    expect(carried[0]).toMatchObject({ javyUs: 1_100, starlingMonkeyUs: 950 });
    expect(carried[1]).toMatchObject({ javyUs: 1_000, starlingMonkeyUs: 900 });

    const invalidRoot = fixtureRoot();
    mutateJson(resolve(invalidRoot, "benchmarks/results/wasm-host-wasmtime-hot-runtime.json"), (document) => {
      document[0].auxiliarySourceSha = "not-a-sha";
      document[0].auxiliaryMeasurement = "carried-forward-unchanged-inputs";
      document[0].lanesProvenance = "javyUs/starlingMonkeyUs carried forward.";
    });
    expect(() => packageFixture(invalidRoot)).toThrow(/missing carry provenance/);
  });

  it("reports candidate omissions and returns the documented compare exit code", () => {
    const baseline = packageFixture(fixtureRoot());
    const candidateRoot = fixtureRoot();
    mutateJson(resolve(candidateRoot, "benchmarks/results/latest.json"), (document) => {
      document.splice(1, 1);
    });
    const candidate = packageFixture(candidateRoot);

    expect(compareSnapshots(baseline, candidate).regressions).toContainEqual(
      expect.stringContaining("missing candidate row"),
    );
    expect(runCli(["compare", "--baseline", baseline, "--candidate", candidate])).toBe(1);
  });

  it("accepts an Acorn file measured before its newest lane was added", () => {
    const root = fixtureRoot();
    const newest = COMPILED_LANES.at(-1)!.name;
    mutateJson(resolve(root, "benchmarks/results/acorn-benchmark.json"), (document) => {
      document.benchmarks = document.benchmarks.filter(({ name }: { name: string }) => name !== newest);
    });
    expect(() => packageFixture(root)).not.toThrow();
  });

  it("publishes canonical promoted loadtime assets to both Pages destinations", () => {
    const buildPages = readFileSync(resolve(import.meta.dirname, "../scripts/build-pages.js"), "utf8");
    expect(buildPages).toContain(
      'resolvePreferredFileOrNull(\n  join(BENCHMARKS_RESULTS_DIR, "loadtime"),\n  join(PUBLIC_BENCH, "loadtime"),',
    );
    expect(buildPages).toContain('copyDirectory(loadtimeSource, join(TOP_BENCH_RESULTS, "loadtime"))');
    expect(buildPages).toContain('copyDirectory(loadtimeSource, join(PLAYGROUND_BENCHMARKS_RESULTS_DIR, "loadtime"))');
  });

  it("makes refresh freshness fail closed while preserving benchmark history", () => {
    const workflow = readFileSync(resolve(import.meta.dirname, "../.github/workflows/benchmark-refresh.yml"), "utf8");
    const cleanup = workflow.slice(
      workflow.indexOf("- name: Remove checkout-stale benchmark outputs"),
      workflow.indexOf("- name: Measure candidate"),
    );
    for (const artifact of [
      "latest.json",
      "latest.md",
      "playground-benchmark-sidebar.json",
      "playground-benchmark-sidebar-no-jit.json",
      "size-benchmarks.json",
      "loadtime-benchmarks.json",
      "wasm-host-wasmtime-hot-runtime.json",
      "wasm-host-wasmtime-module-size-per-test.json",
      "acorn-benchmark.json",
      "loadtime",
    ]) {
      expect(cleanup).toContain(artifact);
    }
    expect(cleanup).not.toContain('"$results/history.json"');
    expect(workflow).toContain("- name: Detect auxiliary benchmark changes");
    expect(workflow).toContain('auxiliary_mode="inherit"');
    expect(workflow).toContain('if [ "${{ github.ref }}" = "refs/heads/main" ] &&');
    expect(workflow).toContain('auxiliary_mode="measure"');
    expect(workflow).toContain('elif [ "${{ github.event_name }}" = "workflow_dispatch" ]; then');
    expect(workflow).toContain("- name: Install and verify pinned Javy");
    expect(workflow).toContain("if: steps.auxiliary.outputs.mode == 'measure'");
    expect(workflow).toContain("BENCHMARK_AUXILIARY_RUNTIME_BASELINE");
    expect(workflow).toContain("website/public/benchmarks/competitive/programs");
    // (#6799) The workflow has no `pull_request` trigger, so PR-only steps
    // (base measurement, same-run comparison, timing-migration notice) were
    // dead and are gone; nothing may branch on that event any more.
    expect(workflow).not.toMatch(/event_name\s*[!=]=\s*'pull_request'/);
    expect(workflow).not.toMatch(/event_name \}\}" !?= "pull_request"/);
    expect(workflow).not.toContain("legacy_manifest_javy");
    const promotion = workflow.slice(workflow.indexOf("promote-benchmarks:"));
    expect(promotion).toContain("- name: Checkout trusted measured main revision");
    expect(promotion).toContain("ref: ${{ needs.measure-and-gate.outputs.source_sha }}");
    expect(promotion).not.toContain("ref: main");
  });
});

// ---------------------------------------------------------------------------
// #3904 prerequisite — failed-strategy rows are legal in latest.json
// ---------------------------------------------------------------------------
//
// These tests pin the tolerant behaviour: a failed or paused lane is a row
// that explains itself, never a missing one.

describe("validateInternalSuite — failed strategy rows (#3904 prerequisite)", () => {
  const ok = [
    { name: "string/split", strategy: "js", medianMs: 0.25 },
    { name: "string/split", strategy: "gc-native", compilerPath: "prepared-ir", medianMs: 0.87 },
  ];

  it("accepts a well-formed suite with no failed rows", () => {
    expect(() => validateInternalSuite(ok)).not.toThrow();
  });

  it("accepts a failed row carrying zero timings and an error message", () => {
    const rows = [
      ...ok,
      {
        name: "string/split",
        strategy: "linear-memory",
        compilerPath: "prepared-ir",
        medianMs: 0,
        status: "failed",
        error: "memory access out of bounds",
      },
    ];
    expect(() => validateInternalSuite(rows)).not.toThrow();
  });

  it("still rejects a zero median on a row that does NOT declare failure", () => {
    const rows = [...ok, { name: "string/split", strategy: "linear-memory", compilerPath: "prepared-ir", medianMs: 0 }];
    expect(() => validateInternalSuite(rows)).toThrow(/medianMs must be a positive number/);
  });

  it("requires a failed row to explain itself", () => {
    const rows = [
      ...ok,
      { name: "string/split", strategy: "linear-memory", compilerPath: "prepared-ir", medianMs: 0, status: "failed" },
    ];
    expect(() => validateInternalSuite(rows)).toThrow(/error must be a non-empty message/);
  });

  it("refuses a failed JS reference row — the baseline must always measure", () => {
    const rows = [{ name: "string/split", strategy: "js", medianMs: 0, status: "failed", error: "boom" }];
    expect(() => validateInternalSuite(rows)).toThrow(/JS baseline must always measure/);
  });

  // (#8054) CI measures only the Prepared whole-program path, and every Wasm row says so.
  it("requires every Wasm row to name the Prepared path", () => {
    const rows = [ok[0]!, { name: "string/split", strategy: "gc-native", medianMs: 0.87 }];
    expect(() => validateInternalSuite(rows)).toThrow(/compilerPath must be "prepared-ir"/);
  });

  it("accepts a paused Wasm row that names the issue it waits for, and nothing vaguer", () => {
    const paused = { name: "dom/x", strategy: "gc-native", compilerPath: "prepared-ir", medianMs: 0 };
    const js = { name: "dom/x", strategy: "js", medianMs: 0.1 };
    expect(() => validateInternalSuite([js, { ...paused, pausedUntil: "#8053" }])).not.toThrow();
    expect(() => validateInternalSuite([js, { ...paused, pausedUntil: "later" }])).toThrow(/pausedUntil/);
    expect(() => validateInternalSuite([{ ...js, medianMs: 0, pausedUntil: "#8053" }])).toThrow(/pauses the JS/);
  });

  it("keeps a paused row unmeasured: zero timings, no status, no compile figures", () => {
    const js = { name: "dom/x", strategy: "js", medianMs: 0.1 };
    const paused = {
      name: "dom/x",
      strategy: "gc-native",
      compilerPath: "prepared-ir",
      pausedUntil: "#8053",
      totalMs: 0,
      avgMs: 0,
      medianMs: 0,
      p95Ms: 0,
    };
    expect(() => validateInternalSuite([js, paused])).not.toThrow();
    expect(() => validateInternalSuite([js, { ...paused, medianMs: 0.5 }])).toThrow(/medianMs must be 0 on a paused/);
    expect(() => validateInternalSuite([js, { ...paused, p95Ms: 2 }])).toThrow(/p95Ms must be 0 on a paused/);
    expect(() => validateInternalSuite([js, { ...paused, binarySize: 100 }])).toThrow(/binarySize must be absent/);
    // `status: "failed"` makes a row a failed one; no other status may ride on a paused row.
    expect(() => validateInternalSuite([js, { ...paused, status: "skipped" }])).toThrow(/status must be absent/);
  });

  it("rejects a compile path on the JS reference row, which compiles nothing", () => {
    const rows = [{ ...ok[0]!, compilerPath: "prepared-ir" }, ok[1]!];
    expect(() => validateInternalSuite(rows)).toThrow(/compilerPath must be absent on the JS row/);
  });
});

// (#8054) The lanes `benchmarks/run.ts` measures, and the trend series that keeps its names across the switch.
describe("validateInternalSuite / validateInternalHistory — strategy allow-list and compile path (#8054)", () => {
  const js = { name: "b", strategy: "js", medianMs: 1 };

  it("rejects a strategy run.ts does not measure, including the retired host-call lane", () => {
    for (const strategy of ["host-call", "gc_native", ""]) {
      expect(() =>
        validateInternalSuite([js, { name: "b", strategy, compilerPath: "prepared-ir", medianMs: 1 }]),
      ).toThrow(/strategy must be one of js, gc-native, linear-memory/);
    }
  });

  const before = {
    timestamp: "2026-11-01T00:00:00.000Z",
    benchmarks: { b: { js: 1, "host-call": 2, "gc-native": 3 } },
  };
  const after = {
    timestamp: "2026-12-16T00:00:00.000Z",
    benchmarks: { b: { js: 1, "gc-native": 30 } },
    compilerPaths: { "gc-native": "prepared-ir" },
  };

  it("accepts pre-switch points without a compile path and labelled points after it", () => {
    expect(() => validateInternalHistory([before, after])).not.toThrow();
  });

  it("rejects an unlabelled Wasm point after the switch, and a retired lane after it", () => {
    const unlabelled = { timestamp: "2026-12-17T00:00:00.000Z", benchmarks: { b: { "gc-native": 3 } } };
    expect(() => validateInternalHistory([before, after, unlabelled])).toThrow(/does not name its compile path/);
    const hostCall = {
      ...after,
      timestamp: "2026-12-17T00:00:00.000Z",
      benchmarks: { b: { "gc-native": 3, "host-call": 2 } },
    };
    expect(() => validateInternalHistory([before, after, hostCall])).toThrow(/not a measured strategy after the/);
  });

  it("rejects a compile path that is not the Prepared one, or one claimed for js", () => {
    expect(() => validateInternalHistory([{ ...after, compilerPaths: { "gc-native": "ordinary" } }])).toThrow(
      /must be a Wasm strategy on "prepared-ir"/,
    );
    expect(() => validateInternalHistory([{ ...after, compilerPaths: { js: "prepared-ir" } }])).toThrow(
      /must be a Wasm strategy/,
    );
  });

  it("rejects points out of timestamp order and medians that are not numbers", () => {
    expect(() => validateInternalHistory([after, before])).toThrow(/out of timestamp order/);
    expect(() => validateInternalHistory([{ ...before, benchmarks: { b: { js: "1" } } }])).toThrow(/finite/);
  });

  it("rejects a zero median: failed and paused lanes stay out of the trend series", () => {
    expect(() => validateInternalHistory([{ ...after, benchmarks: { b: { js: 1, "gc-native": 0 } } }])).toThrow(
      /finite positive median/,
    );
  });

  it("accepts only the timestamp shape toISOString writes", () => {
    for (const timestamp of ["2026-12-16", "2026-12-16T00:00:00Z", "December 16, 2026", "2026-02-30T00:00:00.000Z"]) {
      expect(() => validateInternalHistory([{ ...before, timestamp }])).toThrow(/ISO 8601 UTC timestamp/);
    }
  });

  it("rejects a compile path for a strategy the point does not measure", () => {
    const point = { ...after, compilerPaths: { "gc-native": "prepared-ir", "linear-memory": "prepared-ir" } };
    expect(() => validateInternalHistory([point])).toThrow(/linear-memory names a strategy the point does not measure/);
  });
});

// (#8054 slice 2) Size and loadtime rows come from the Prepared path; DOM entries are paused rows.
describe("size and loadtime artifacts on the Prepared path (#8054)", () => {
  const sizePath = (root: string) => resolve(root, "benchmarks/results/size-benchmarks.json");
  const loadtimePath = (root: string) => resolve(root, "benchmarks/results/loadtime-benchmarks.json");
  const paused = { name: "dom", label: "DOM", compilerPath: "prepared-ir", pausedUntil: "#8053" };

  function withPausedDom(root: string): string {
    mutateJson(sizePath(root), (document) => {
      document.howItWorks.dom = paused;
      document.benchmarks.push(paused);
    });
    mutateJson(loadtimePath(root), (document) => {
      document.benchmarks.push({ ...paused, path: "examples/dom.ts" });
    });
    return root;
  }

  it("packages paused DOM rows without assets or figures, and skips them in comparisons", () => {
    const baseline = packageFixture(withPausedDom(fixtureRoot()));
    const report = compareSnapshots(baseline, packageFixture(withPausedDom(fixtureRoot())));
    expect(report.regressions).toHaveLength(0);
  });

  it("rejects a paused row that carries figures or assets, or names no issue", () => {
    const figures = withPausedDom(fixtureRoot());
    mutateJson(sizePath(figures), (document) => {
      document.benchmarks[1].wasmSizeGzip = 10;
    });
    expect(() => packageFixture(figures)).toThrow(/benchmarks\/dom.wasmSizeGzip must be absent on a paused row/);

    const assets = withPausedDom(fixtureRoot());
    mutateJson(loadtimePath(assets), (document) => {
      document.benchmarks[1].wasmUrl = "loadtime/dom.wasm";
    });
    expect(() => packageFixture(assets)).toThrow(/wasmUrl must be absent on a paused row/);

    const vague = withPausedDom(fixtureRoot());
    mutateJson(sizePath(vague), (document) => {
      document.howItWorks.dom.pausedUntil = "DOM support";
    });
    expect(() => packageFixture(vague)).toThrow(/pausedUntil must name the issue/);
  });

  it("requires the Prepared path on every size and loadtime row, and a host-free module", () => {
    const ordinarySize = fixtureRoot();
    mutateJson(sizePath(ordinarySize), (document) => {
      document.benchmarks[0].compilerPath = "ordinary";
    });
    expect(() => packageFixture(ordinarySize)).toThrow(/benchmarks\/bench.compilerPath must be "prepared-ir"/);

    const ordinaryLoadtime = fixtureRoot();
    mutateJson(loadtimePath(ordinaryLoadtime), (document) => {
      document.benchmarks[0].compilerPath = "ordinary";
    });
    expect(() => packageFixture(ordinaryLoadtime)).toThrow(/benchmarks\[0\].compilerPath must be "prepared-ir"/);

    const hostJs = fixtureRoot();
    mutateJson(sizePath(hostJs), (document) => {
      document.benchmarks[0].hostJsGzip = 300;
    });
    expect(() => packageFixture(hostJs)).toThrow(/hostJsGzip must be 0 on a host-free module/);
  });

  const refused = {
    name: "refused",
    label: "refused",
    compilerPath: "prepared-ir",
    status: "failed",
    error: "Prepared path refused bench_refused (refused): unsupported",
  };

  function withRow(root: string, sizeRow: object, loadtimeRow: object): string {
    mutateJson(sizePath(root), (document) => document.benchmarks.push(sizeRow));
    mutateJson(loadtimePath(root), (document) => document.benchmarks.push(loadtimeRow));
    return root;
  }

  it("publishes a failed row with its refusal, and reports a measured module that now fails", () => {
    const failed = withRow(fixtureRoot(), refused, { ...refused, path: "examples/refused.ts" });
    expect(() => packageFixture(failed)).not.toThrow();

    const silent = withRow(fixtureRoot(), { ...refused, error: "" }, { ...refused, path: "examples/refused.ts" });
    expect(() => packageFixture(silent)).toThrow(/benchmarks\/refused.error must be a non-empty message/);

    const candidate = fixtureRoot();
    mutateJson(sizePath(candidate), (document) => {
      document.benchmarks.push(sizeRow({ name: "second" }));
      document.benchmarks[0] = { ...refused, name: "bench" };
    });
    mutateJson(loadtimePath(candidate), (document) => {
      document.benchmarks.push({ ...document.benchmarks[0], name: "second" });
      document.benchmarks[0] = { ...refused, name: "bench", path: "examples/bench.ts" };
    });
    const report = compareSnapshots(packageFixture(fixtureRoot()), packageFixture(candidate));
    // The size comparison names the failure once; the loadtime timing and asset comparisons skip the row.
    expect(report.regressions).toEqual(["size benchmarks/bench: candidate failed: " + refused.error]);
  });

  it("notes a measured module that is now paused, without a regression", () => {
    const candidate = fixtureRoot();
    mutateJson(sizePath(candidate), (document) => {
      document.benchmarks.push(sizeRow({ name: "second" }));
      document.benchmarks[0] = { ...paused, name: "bench" };
    });
    mutateJson(loadtimePath(candidate), (document) => {
      document.benchmarks.push({ ...document.benchmarks[0], name: "second" });
      document.benchmarks[0] = { ...paused, name: "bench", path: "examples/bench.ts" };
    });
    const report = compareSnapshots(packageFixture(fixtureRoot()), packageFixture(candidate));
    expect(report.regressions).toEqual([]);
    expect(report.notes).toContain("size benchmarks/bench: paused until #8053");
  });

  it("requires each benchmark in the same state in the size and loadtime artifacts", () => {
    const mismatch = withRow(fixtureRoot(), paused, { ...paused, pausedUntil: "#9999", path: "examples/dom.ts" });
    expect(() => packageFixture(mismatch)).toThrow(/same benchmarks, each in the same state/);

    const failedVsPaused = withRow(fixtureRoot(), refused, { ...paused, name: "refused", path: "examples/dom.ts" });
    expect(() => packageFixture(failedVsPaused)).toThrow(/same benchmarks, each in the same state/);
  });

  it("rejects a snapshot that measures no module", () => {
    const nothing = fixtureRoot();
    mutateJson(sizePath(nothing), (document) => {
      document.howItWorks = { dom: paused };
      document.benchmarks = [{ ...paused, name: "bench" }];
    });
    mutateJson(loadtimePath(nothing), (document) => {
      document.benchmarks = [{ ...paused, name: "bench", path: "examples/bench.ts" }];
    });
    expect(() => packageFixture(nothing)).toThrow(/measures no module: every row is paused or failed/);
  });

  it("requires a measured row to name its wasm-opt level", () => {
    const unoptimized = fixtureRoot();
    mutateJson(sizePath(unoptimized), (document) => {
      document.benchmarks[0].wasmOptimized = undefined;
    });
    expect(() => packageFixture(unoptimized)).toThrow(/benchmarks\/bench.wasmOptimized must be true/);

    const noLevel = fixtureRoot();
    mutateJson(loadtimePath(noLevel), (document) => {
      document.benchmarks[0].wasmOptimizeLevel = undefined;
    });
    expect(() => packageFixture(noLevel)).toThrow(/benchmarks\[0\].wasmOptimizeLevel must name the wasm-opt level/);
  });

  /** Rewrite a packaged snapshot's results into the shape the ordinary pipeline published, and re-hash the manifest. */
  function preSwitchSnapshot(): string {
    const snapshot = packageFixture(fixtureRoot());
    const results = resolve(snapshot, "benchmarks/results");
    const ordinary = (row: Record<string, unknown>) => {
      const { compilerPath: _path, ...rest } = row;
      return rest;
    };
    mutateJson(resolve(results, "latest.json"), (rows) => rows.splice(0, rows.length, ...rows.map(ordinary)));
    for (const file of ["playground-benchmark-sidebar.json", "playground-benchmark-sidebar-no-jit.json"]) {
      mutateJson(resolve(results, file), (rows) => rows.splice(0, rows.length, ...rows.map(ordinary)));
    }
    mutateJson(resolve(results, "size-benchmarks.json"), (document) => {
      const legacy = (row: Record<string, unknown>) => ({ ...ordinary(row), hostJsGzip: 900, hostJsParseMs: 5 });
      document.howItWorks.sample = legacy(document.howItWorks.sample);
      document.benchmarks = document.benchmarks.map(legacy);
    });
    mutateJson(resolve(results, "loadtime-benchmarks.json"), (document) => {
      document.benchmarks = document.benchmarks.map(ordinary);
    });
    mutateJson(resolve(results, "benchmark-manifest.json"), (manifest) => {
      for (const artifact of manifest.artifacts) {
        const path = resolve(snapshot, artifact.path);
        artifact.bytes = statSync(path).size;
        artifact.sha256 = createHash("sha256").update(readFileSync(path)).digest("hex");
      }
    });
    return snapshot;
  }

  it("reports a path switch instead of comparing lanes the baseline packaged before the Prepared switch", () => {
    const baseline = preSwitchSnapshot();
    expect(() => validateSnapshot(baseline)).toThrow(/compilerPath must be "prepared-ir"/);

    const report = compareSnapshots(baseline, packageFixture(fixtureRoot()));
    expect(report.regressions).toEqual([]);
    for (const lane of ["internal-suite", "playground-warm", "playground-no-jit", "size-loadtime"]) {
      expect(report.notes.some((note) => note.startsWith(`${lane}: path switched`))).toBe(true);
    }
    expect(report.notes.some((note) => note.startsWith("wasmtime"))).toBe(false);
  });
});
