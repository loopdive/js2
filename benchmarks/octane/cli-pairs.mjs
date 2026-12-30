// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10511) Build with the shipped command line. Each output directory is
// independent, including the compiler's performance report.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CLI_BENCHMARKS, cliPair, provenShare } from "./cli-cases.mjs";
import { MANIFEST, REPO_ROOT, sha256 } from "./fetch.mjs";

const runner = fileURLToPath(new URL("./cli-run.mjs", import.meta.url));
const cli = join(REPO_ROOT, "dist/cli.js");
const flags = ["--target", "wasi", "-O"];
const beside = process.argv.slice(2);
if (beside.length > 1 || (beside.length && beside[0] !== "--beside-linear"))
  throw new Error("expected [--beside-linear]");
const options = { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 180_000 };
const result = {
  revision: execFileSync("git", ["rev-parse", "HEAD"], { ...options, cwd: REPO_ROOT }).trim(),
  octane: MANIFEST.commit,
  compiler: execFileSync(process.execPath, [cli, "--version"], options).trim(),
  cpu: cpus()[0]?.model,
  node: process.version,
  v8: process.versions.v8,
  date: new Date().toISOString(),
  flags: [...flags, ...beside],
  cases: {},
};

function build(root, bench, name, source) {
  const dir = join(root, bench, name);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "program.js");
  writeFileSync(file, source);
  const start = performance.now();
  execFileSync(process.execPath, [cli, file, ...result.flags, "--out", dir], options);
  const buildMs = performance.now() - start;
  const { types } = JSON.parse(readFileSync(join(dir, "program.performance.json"), "utf8"));
  const share = provenShare(bench, types);
  const lanes = { v8: file, wasmgc: join(dir, "program.wasm") };
  if (beside.length) lanes.linear = join(dir, "program.linear.wasm");
  const files = {};
  for (const [lane, path] of Object.entries(lanes)) {
    const bytes = readFileSync(path);
    files[lane] = { path, bytes: bytes.length, sha256: sha256(bytes), samples: [] };
  }
  return { buildMs, types, provenShare: share, files };
}

function sample(file, expected) {
  const start = performance.now();
  const p = spawnSync(process.execPath, ["--no-warnings", runner, file.path], options);
  const wallMs = performance.now() - start;
  if (p.error) throw p.error;
  if (p.status !== 0 || p.stdout.trim() !== expected) {
    throw new Error(`${file.path} expected ${expected}, got ${p.stdout} (exit ${p.status}) ${p.stderr}`);
  }
  const timing = JSON.parse(p.stderr);
  if (!(timing.runMs > 0) || !Number.isFinite(timing.runMs)) throw new Error("invalid measurement");
  file.samples.push({ ...timing, wallMs });
}

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const last = sorted.length - 1;
  return (sorted[Math.floor(last / 2)] + sorted[Math.ceil(last / 2)]) / 2;
}

function compare(root, bench) {
  const { base, changed, expected } = cliPair(bench);
  const pair = { base: build(root, bench, "base", base), changed: build(root, bench, "changed", changed) };
  const slowdown = {};
  for (const lane of Object.keys(pair.base.files)) {
    const control = pair.base.files[lane];
    const variant = pair.changed.files[lane];
    for (let i = 0; i < 6; i++) {
      for (const file of i % 2 ? [variant, control] : [control, variant]) sample(file, expected);
    }
    for (const file of [control, variant]) file.medianMs = median(file.samples.map((s) => s.runMs));
    slowdown[lane] = median(variant.samples.map((s, i) => s.runMs / control.samples[i].runMs));
  }
  return { ...pair, slowdown };
}

const root = mkdtempSync(join(tmpdir(), "js2-octane-"));
try {
  for (const bench of CLI_BENCHMARKS) {
    result.cases[bench] = compare(root, bench);
    console.error(bench, result.cases[bench].slowdown);
  }
  console.log(JSON.stringify(result, (key, value) => (key === "path" ? undefined : value), 2));
} finally {
  rmSync(root, { recursive: true, force: true });
}
