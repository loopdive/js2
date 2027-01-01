// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join, resolve } from "node:path";

import { fingerprint } from "./checkpoint.mjs";

const here = import.meta.dirname;
const caller = join(here, "measure.mjs");
const answer = "bc938e475e3dc3c8fa7937f879adcbb99ccd122a151044ff6c0026ce77e2d80c";
const diagnosticAnswer = "46f6db2896e0eaac1d931e4d2ed86c1fb507966e7b721fa4deb0732956924de6";
const inputs = ["workload.mjs", "entry.mjs", "measure.mjs", "native.c", "run.mjs", "build.mjs", "checkpoint.mjs"];
const programs = ["plain", "trained"];
const artifacts = [...programs, "raw.wasm"];
const calls = 12;
const host = () => ({
  cpu: cpus()[0].model,
  platform: process.platform,
  arch: process.arch,
  node: process.version,
  v8: process.versions.v8,
});

function fingerprints(dir, names) {
  return Object.fromEntries(
    names.map((name) => {
      const data = readFileSync(join(dir, name));
      return [name, fingerprint(data)];
    }),
  );
}

export function checkAnswers(output, expected, verification) {
  const answer = Buffer.from(expected, "utf16le");
  const diagnostics = Buffer.from(verification, "utf16le");
  const end = calls * answer.length;
  assert.equal(output.length, end + diagnostics.length, "wrong native verification byte count");
  assert(diagnostics.equals(output.subarray(end)), "wrong native diagnostics");
  for (let i = 0; i < calls; i++) {
    const bytes = output.subarray(i * answer.length, (i + 1) * answer.length);
    assert(answer.equals(bytes), "wrong native answer in round " + (i + 1));
  }
}

function verifiedPrograms(folder, expected, verification) {
  return programs.map((name) => {
    const exe = join(folder, name);
    const maxBuffer = (calls * expected.length + verification.length) * 2;
    checkAnswers(execFileSync(exe, ["verify"], { timeout: 240000, maxBuffer }), expected, verification);
    return { name, exe };
  });
}

export function checked(output, native, expected) {
  let row;
  if (native) {
    const newline = output.indexOf(10);
    assert(newline > 0);
    row = JSON.parse(output.subarray(0, newline));
    assert.deepEqual(output.subarray(newline + 1), Buffer.from(expected, "utf16le"));
    assert(Number.isFinite(row.init) && row.init >= 0);
  } else {
    row = JSON.parse(output);
    assert.equal(row.text, expected);
    assert.equal(hash("sha256", row.text), answer);
    assert.equal(row.chars, row.text.length);
    delete row.text;
    delete row.verification;
  }
  assert.equal(row.chars, expected.length);
  assert.equal(row.times.length, calls);
  assert(row.times.every((t) => Number.isFinite(t) && (expected === "OK🌐" ? t >= 0 : t > 0)));
  const rss = native ? row.peakKiB : row.endKiB;
  assert(Number.isSafeInteger(rss) && rss > 0);
  const sum = (start) => row.times.slice(start).reduce((a, b) => a + b, 0);
  const mean = (start) => sum(start) / (calls - start);
  return { ...row, firstMs: row.times[0], warmMs: mean(4), lateMs: mean(8), totalMs: sum(0) };
}

function sample([exe, ...args], native, expected) {
  const start = performance.now();
  const raw = execFileSync(exe, args, { timeout: 240000 });
  const processMs = performance.now() - start;
  const row = checked(raw, native, expected);
  return { ...row, processMs, residualMs: processMs - row.totalMs - (row.init ?? 0) };
}

export function checkDiagnostics(text, verification) {
  assert(
    typeof verification === "string" && verification.startsWith(text + "\n"),
    "verification changed the timed answer",
  );
  assert.equal(hash("sha256", Buffer.from(verification, "utf16le")), diagnosticAnswer, "wrong TypeScript diagnostics");
}

function verifyJS(exe, ...args) {
  const raw = execFileSync(exe, [...args, "verify"], { timeout: 240000 });
  const { text, verification } = JSON.parse(raw);
  checkDiagnostics(text, verification);
  return { text, verification, row: checked(raw, false, text) };
}

export function reference() {
  assert.equal(
    hash("sha256", readFileSync(new URL(import.meta.resolve("typescript")))),
    "3ae902c92cc44dace175c0e69e13a4b0899f6983c6121d76b9ab8dd5795e7675",
  );
  return verifyJS(process.execPath, caller);
}

// A Williams order balances both positions and adjacent pairs in one even-sized block.
export function order(keys, i) {
  return keys.map((_, j) => keys[(i + (j % 2 ? (j + 1) / 2 : -j / 2) + keys.length) % keys.length]);
}

function median(values) {
  assert(values.length && values.every(Number.isFinite));
  values.sort((a, b) => a - b);
  const mid = values.length >> 1;
  return values.length % 2 ? values[mid] : (values[mid] + values[mid - 1]) / 2;
}

export function summary(groups, keys) {
  assert(groups.length && groups.length % keys.length === 0);
  return Object.fromEntries(
    keys.map((key) => {
      const values = groups.map((group) => group[key]);
      const metrics = ["firstMs", "warmMs", "lateMs", "processMs", "residualMs"];
      for (const field of ["init", "peakKiB", "endKiB"]) if (values[0][field] !== undefined) metrics.push(field);
      const result = Object.fromEntries(metrics.map((m) => [m, median(values.map((v) => v[m]))]));
      const paired = (field) =>
        Object.fromEntries(keys.map((base) => [base, median(groups.map((g) => g[base][field] / g[key][field]))]));
      return [key, { ...result, vs: paired("warmMs"), vsLate: paired("lateMs") }];
    }),
  );
}

function compilerCommit() {
  const options = { cwd: resolve(here, "../.."), encoding: "utf8" };
  const changes = execFileSync(
    "git",
    ["--no-optional-locks", "status", "--short", "--", "src", "scripts/lib"],
    options,
  );
  assert.equal(changes, "", "compiler changes during benchmark or uncommitted inputs");
  return execFileSync("git", ["rev-parse", "HEAD"], options).trim();
}

export async function replay(trainingDir, identity, expected, fixedRankSha256, verification) {
  const manifest = readFileSync(join(trainingDir, "fields.json"));
  const record = JSON.parse(manifest);
  const producer = { ...identity };
  if (fixedRankSha256 !== undefined) {
    assert.equal(hash("sha256", manifest), fixedRankSha256, "wrong field training manifest");
    assert.match(record.identity.commit, /^[a-f0-9]{40}$/);
    producer.commit = record.identity.commit;
  }
  assert.deepEqual(record.identity, producer, "field training requires identical compiler, inputs and host");
  const bytes = readFileSync(join(trainingDir, "raw.wasm"));
  assert.deepEqual(record.artifacts, { "raw.wasm": fingerprint(bytes) }, "field training module changed");
  // A stale or edited ranking must never silently become the static control.
  const { checkWasm } = await import("./build.mjs");
  assert.deepEqual(await checkWasm(bytes, expected, true, identity.fixture ? expected : verification), record.profile);
  return fixedRankSha256 === undefined ? record : { ...record, fixedRankSha256 };
}

export function buildInputs(mode, [out, ...folders]) {
  const rank = mode.endsWith("rank");
  const directory = (path) => {
    assert(path && !path.startsWith("--"), "expected directory before flag");
    return resolve(path);
  };
  const dir = directory(out);
  const resume = mode.endsWith("resume") ? directory(folders.shift()) : undefined;
  assert(folders.length <= (rank ? 0 : 2), "unexpected training arguments");
  const trainingDir = folders.length ? directory(folders[0]) : undefined;
  const flag = folders[1];
  if (flag !== undefined) assert.match(flag, /^--fixed-rank=[0-9a-f]{64}$/);
  return { dir, fixture: mode.startsWith("fixture"), rank, resume, trainingDir, fixedRankSha256: flag?.split("=")[1] };
}

async function build({ dir, fixture, rank, trainingDir, resume, fixedRankSha256 }) {
  const { text: expected, verification } = fixture ? { text: "OK🌐", verification: "OK🌐" } : reference();
  const commit = compilerCommit();
  const sources = fingerprints(here, inputs);
  const identity = { fixture, commit, host: host(), sources };
  const { compileModule } = await import("./build.mjs");
  const order = { schema: "wasmgc-field-order-v1", layouts: [], wideFields: "instrument" };
  const training = trainingDir
    ? await replay(trainingDir, identity, expected, fixedRankSha256, verification)
    : undefined;
  const assertCurrent = () => {
    assert.deepEqual(fingerprints(here, inputs), sources);
    assert.equal(compilerCommit(), commit);
  };
  mkdirSync(dir);
  const { raw, ...metrics } = await compileModule(dir, expected, fixture, rank ? order : training?.profile, {
    identity,
    training,
    resume,
    assertCurrent,
    verification,
  });
  const original = fingerprints(dir, rank ? ["raw.wasm"] : artifacts);
  if (!rank) {
    assert.deepEqual(original["raw.wasm"], raw, "module changed during native build");
    for (const { exe } of verifiedPrograms(dir, expected, verification)) sample([exe], true, expected);
  }
  assertCurrent();
  const result = rank
    ? { identity, artifacts: original, ...metrics }
    : { ...identity, artifacts: original, ...metrics, training };
  writeFileSync(join(dir, rank ? "fields.json" : "build.json"), JSON.stringify(result, null, 2), { flag: "wx" });
  return result;
}

export function requireMatchingBuilds(builds) {
  const pins = builds.map((b) => b.training?.fixedRankSha256).filter((pin) => pin !== undefined);
  assert(new Set(pins).size <= 1, "cannot compare different fixed field rankings");
  const first = builds[0];
  const graph = first.graph;
  assert(Number.isSafeInteger(graph?.bytes) && graph.bytes > 0, "missing or invalid graph size");
  assert.match(graph.sha256, /^[a-f0-9]{64}$/, "missing or invalid graph digest");
  for (const build of builds) {
    assert.equal(build.fixture, false);
    assert.deepEqual(build.graph, graph, "resolved worker inputs differ");
    if (build.training) assert.deepEqual(build.training.graph, graph, "field training graph differs");
    assert.deepEqual(build.options, first.options);
    assert.deepEqual(build.native.tool, first.native.tool);
    assert.equal(build.native.system, first.native.system);
    assert.equal(build.native.maxTrainingBodyBytes, first.native.maxTrainingBodyBytes);
  }
}

// --compile alone bundles a runtime. Bun 1.5's AOT compiler reports a
// 128-bit build ID and embeds the same bytes in the emitted executable.
export function bunAotCommand(output) {
  return ["build", "--compile", "--aot", caller, "--outfile", output];
}

export function bunBuildId(log, binary) {
  const ids = [...log.matchAll(/^[ \t]*build id[ \t]+([a-f0-9]{32})[ \t]*$/gm)];
  assert.equal(ids.length, 1, "expected one Bun AOT build ID");
  const id = ids[0][1];
  assert(binary.includes(Buffer.from(id, "hex")), "Bun AOT build ID missing from executable");
  return id;
}

export function buildBunAot(dir) {
  const query = "console.log(JSON.stringify({version:Bun.version,revision:Bun.revision,compiler:process.execPath}))";
  const tool = JSON.parse(execFileSync("bun", ["-e", query]));
  assert.match(tool.version, /^\d+\.\d+\.\d+/);
  assert.match(tool.revision, /^[a-f0-9]{40}$/);
  const compilerSha256 = hash("sha256", readFileSync(tool.compiler));
  const output = join(dir, "bun-aot");
  const argv = bunAotCommand(output);
  const start = performance.now();
  const log = execFileSync(tool.compiler, argv, { encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
  const bunBuildMs = performance.now() - start;
  const binary = readFileSync(output);
  const buildId = bunBuildId(log, binary);
  assert.equal(hash("sha256", readFileSync(tool.compiler)), compilerSha256, "Bun compiler changed during build");
  assert.equal(verifyJS(output).row.version, tool.version);
  const bun = { "bun-aot": { bytes: binary.length, sha256: hash("sha256", binary) } };
  return { bun, bunBuildMs, bunVersion: tool.version, bunAot: { ...tool, compilerSha256, argv, buildId } };
}

function compare(dir, folders) {
  const { text, verification } = reference();
  const sources = fingerprints(here, inputs);
  const builds = folders.map((folder) => {
    const build = JSON.parse(readFileSync(join(folder, "build.json")));
    assert.deepEqual(build.host, host());
    assert.deepEqual(build.sources, sources);
    assert.deepEqual(build.artifacts, fingerprints(folder, artifacts));
    return build;
  });
  requireMatchingBuilds(builds);
  mkdirSync(dir);
  const referenceBuild = buildBunAot(dir);
  const commands = new Map([
    ["Node", [process.execPath, caller]],
    ["Bun", [join(dir, "bun-aot")]],
  ]);
  folders.forEach((folder, i) => {
    for (const { name, exe } of verifiedPrograms(folder, text, verification)) commands.set(i + "-" + name, [exe]);
  });
  const keys = [...commands.keys()];
  const groups = [];
  for (let i = 0; i < keys.length * 2; i++) {
    const group = {};
    for (const key of order(keys, i)) group[key] = sample(commands.get(key), key !== "Node" && key !== "Bun", text);
    assert.equal(group.Node.version, process.version, "unexpected Node runtime");
    assert.equal(group.Bun.version, referenceBuild.bunVersion, "unexpected Bun runtime");
    writeFileSync(join(dir, "groups.jsonl"), JSON.stringify(group) + "\n", { flag: "a" });
    groups.push(group);
  }
  assert.deepEqual(fingerprints(here, inputs), sources);
  assert.deepEqual(fingerprints(dir, ["bun-aot"]), referenceBuild.bun, "Bun executable changed during comparison");
  folders.forEach((folder, i) => assert.deepEqual(fingerprints(folder, artifacts), builds[i].artifacts));
  const result = {
    host: host(),
    answer,
    diagnosticAnswer,
    sources,
    ...referenceBuild,
    folders,
    builds,
    summary: summary(groups, keys),
  };
  writeFileSync(join(dir, "report.json"), JSON.stringify(result, null, 2), { flag: "wx" });
  return result.summary;
}

if (import.meta.main) {
  const [mode, out, ...folders] = process.argv.slice(2);
  if (mode === "reference" && !out) console.log(reference().row);
  else if (["rank", "fixture-rank", "build", "fixture", "resume", "fixture-resume"].includes(mode))
    console.log(await build(buildInputs(mode, [out, ...folders])));
  else if (mode === "compare" && out && folders.length)
    console.log(
      compare(
        resolve(out),
        folders.map((f) => resolve(f)),
      ),
    );
  else
    throw new Error(
      "expected reference | [fixture-]rank DIR | (fixture | build | [fixture-]resume NEW_DIR) DIR [RANK_DIR [--fixed-rank=SHA256]] | compare REPORT_DIR BUILD_DIR [...]",
    );
}
