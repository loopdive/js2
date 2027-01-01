// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Run from the repository root with node --import tsx scripts/wasi/compat.mjs <suite.tar.gz>.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../../src/index.ts";
import { planWasiCommand } from "../../src/component-model/wrap.ts";
import { wasiFormat } from "../../src/wasi/contracts/wasi-version.ts";

const revision = "de056c60895ff589996da758c91200cda41feebe";
const digest = "f33de2144f1f0d0beac5a070c19f1708f9b505d6b912a19b20af11a4c74e8ac4";
const versions = ["0.1", "0.2", "0.3", "0.3.1", "0.3.2", "latest"];
const languages = ["assemblyscript", "c", "rust"];
const commands = {
  "cli-exit": "process.exit(1);",
  "cli-stdio-roundtrip": `process.stdin.on("data", (chunk: string) => {
    process.stdout.write(chunk);
    process.stderr.write(chunk);
    process.exit(0);
  });`,
  "cli-stdout-flush": `process.stdout.write("READY");
    process.stdin.on("data", (chunk: string) => process.exit(chunk.toString() === "x" ? 0 : 1));`,
};

function unpack(work) {
  const archive = resolve(process.argv[2]);
  assert.equal(createHash("sha256").update(readFileSync(archive)).digest("hex"), digest);
  execFileSync("tar", ["-xzf", archive, "-C", work]);
  return join(work, "wasi-testsuite-" + revision);
}

// Compile once so the input bytes stay identical across all adapter runs.
async function compileCommands(suite, dest) {
  const source = join(suite, "tests/rust/testsuite/wasm32-wasip3");
  mkdirSync(dest);
  const manifest = { name: "JS² TypeScript", version: "wasm32-wasip1" };
  writeFileSync(join(dest, "manifest.json"), JSON.stringify(manifest));
  for (const [name, code] of Object.entries(commands)) {
    const output = await compile(code, {
      target: "wasi",
      wasiVersion: "0.1",
      skipSemanticDiagnostics: true,
      optimize: false,
    });
    assert.deepEqual(
      output.errors.filter((entry) => entry.severity === "error"),
      [],
    );
    writeFileSync(join(dest, name + ".wasm"), output.binary);
    cpSync(join(source, name + ".json"), join(dest, name + ".json"));
  }
}

function rejection(error) {
  const missing = /^no WASI 0.3 answer for the import wasi_snapshot_preview1\.(\w+)$/.exec(error.message);
  if (missing) return "unsupported " + missing[1];
  const duplicate = /duplicate import name `wasi_snapshot_preview1:(\w+)`/.exec(error.message);
  if (duplicate) return "duplicate " + duplicate[1];
  throw error;
}

async function prepareBinaries(sources, dir, version, results) {
  const link = version === "0.1" ? undefined : planWasiCommand({ component: true, wasiVersion: version });
  for (const [language, source] of sources) {
    const dest = join(dir, language);
    cpSync(source, dest, { recursive: true, filter: (path) => !path.endsWith(".wasm") });
    for (const file of readdirSync(source).filter((name) => name.endsWith(".wasm"))) {
      const key = language + "/" + file.slice(0, -5);
      results.set(key, undefined);
      const core = readFileSync(join(source, file));
      try {
        const bytes = link ? (await link.finish(core)).component : core;
        writeFileSync(join(dest, file), bytes);
      } catch (error) {
        results.set(key, rejection(error));
      }
    }
  }
}

function runSuite(suite, dir, results) {
  const json = join(dir, "results.json");
  const suites = new Map();
  for (const folder of readdirSync(dir)) {
    const path = join(dir, folder);
    if (!readdirSync(path).some((name) => name.endsWith(".wasm"))) continue;
    const manifest = JSON.parse(readFileSync(join(path, "manifest.json"), "utf8"));
    suites.set(manifest.name, folder);
  }
  const run = spawnSync(
    "python3",
    [
      join(suite, "test-runner/wasi_test_runner.py"),
      "-r",
      join(suite, "adapters/wasmtime.py"),
      "-t",
      ...suites.values(),
      "--json-output-location",
      json,
      "--disable-colors",
    ],
    {
      cwd: dir,
      env: { ...process.env, WASMTIME: "wasmtime -Wgc=y,function-references=y,tail-call=y,exceptions=y" },
      stdio: "inherit",
      timeout: 180000,
    },
  );
  if (run.error) throw run.error;
  const report = JSON.parse(readFileSync(json, "utf8"));
  for (const group of report.results) recordResults(results, suites.get(group.name), group.tests);
  for (const [key, result] of results) assert(result, "Missing " + key);
  assert.equal(run.status, [...results.values()].includes("fail") ? 1 : 0);
  return report.results[0].runtime.version;
}

function recordResults(results, folder, tests) {
  for (const test of tests) {
    const key = folder + "/" + test.name;
    assert(results.has(key) && results.get(key) === undefined, key);
    assert(test.executed && ["pass", "fail"].includes(test.outcome), key);
    results.set(key, test.outcome);
  }
}

async function measure(work) {
  const suite = unpack(work);
  const sources = new Map(
    languages.map((language) => [language, join(suite, "tests", language, "testsuite", "wasm32-wasip1")]),
  );
  const compiled = join(work, "compiled");
  await compileCommands(suite, compiled);
  sources.set("typescript", compiled);
  const rows = new Map();
  const runtimes = new Set();
  for (const version of versions) {
    console.log("Testing WASI", version);
    const dir = join(work, version);
    const results = new Map();
    await prepareBinaries(sources, dir, version, results);
    runtimes.add(runSuite(suite, dir, results));
    for (const [key, result] of results) {
      if (!rows.has(key)) rows.set(key, []);
      rows.get(key).push(result);
    }
  }
  assert.equal(runtimes.size, 1);
  const lines = [["suite", "case", ...versions.map(wasiFormat)].join(",")];
  for (const [key, results] of [...rows].sort()) {
    assert.equal(results.length, versions.length);
    lines.push([...key.split("/"), ...results].join(","));
  }
  console.log("Wasmtime", ...runtimes, "wasi-testsuite", revision);
  writeFileSync("website/public/wasi-compatibility.csv", lines.join("\n") + "\n");
}

const work = mkdtempSync(join(tmpdir(), "js2-wasi-"));
try {
  await measure(work);
} finally {
  rmSync(work, { recursive: true, force: true });
}
