// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fingerprint, checkpointInputs, saveCheckpoint, readCheckpoint, workerInput } from "./checkpoint.mjs";
import {
  buildInputs,
  checkAnswers,
  checkDiagnostics,
  checked,
  order,
  reference,
  requireMatchingBuilds,
  summary,
} from "./run.mjs";

test("the pinned compiler produces Build 418's diagnostic summary and emitted JS", () => {
  const { text, row, verification } = reference();
  assert.equal(row.chars, 21738);
  assert.match(text, /^40 2322 530 .* 2322 25905 .*\nexport class Store0 /);
  assert(text.includes("export var Level39;"));
  const lines = verification.slice(text.length + 1).split("\n");
  assert.equal(lines.length, 40);
  assert.match(lines[19], /^2322 12825 Type /);
  for (const change of [lines[19].replace("12825", "12826"), lines[19].replace("number", "bigint")]) {
    const wrong = text + "\n" + lines.with(19, change).join("\n");
    assert.equal(wrong.length, verification.length);
    assert.throws(() => checkDiagnostics(text, wrong), /wrong TypeScript diagnostics/);
    const answers = Buffer.from(text.repeat(12) + wrong, "utf16le");
    assert.throws(() => checkAnswers(answers, text, verification), /wrong native diagnostics/);
  }
});

test(
  "Bun AOT checks and emits the same complete TypeScript program as Node",
  {
    skip: process.env.JS2_TEST_BUN_AOT !== "1",
    timeout: 240000,
  },
  async (t) => {
    const { buildBunAot } = await import("./run.mjs");
    const { execFileSync } = await import("node:child_process");
    const dir = scratch(t);
    const { text } = reference();
    const build = buildBunAot(dir);
    const row = checked(execFileSync(join(dir, "bun-aot"), [], { timeout: 60000 }), false, text);
    assert.equal(row.version, build.bunVersion);
    assert.equal(row.chars, 21738);
    t.diagnostic(JSON.stringify(build));
  },
);

test("native verification requires twelve timed-format answers and one diagnostic answer", () => {
  const expected = "OK🌐";
  const answers = Buffer.from(expected.repeat(12) + "detail", "utf16le");
  checkAnswers(answers, expected, "detail");
  assert.throws(() => checkAnswers(answers.subarray(1), expected, "detail"), /byte count/);
  assert.throws(() => checkAnswers(Buffer.concat([answers, Buffer.of(0)]), expected, "detail"), /byte count/);
});

test("the native driver reads each answer before the next call", { skip: process.platform === "win32" }, async (t) => {
  const { assemble, nativeProgram } = await import("../../tests/native-helpers.ts");
  // Change the low surrogate of 🌐 only in round six. Reading just the last answer misses it.
  const wasm = await assemble(String.raw`(module
    (memory (export "memory") 1)
    (data (i32.const 0) "O\00K\00\3c\d8\10\df")
    (global $round (mut i32) (i32.const 0))
    (func (export "__npmCompatStandaloneBenchmark") (param $run f64) (param $index f64) (result f64)
      (if (f64.eq (local.get $run) (f64.const 0))
        (then (return (f64.convert_i32_u (i32.load16_u (i32.mul (i32.trunc_f64_u (local.get $index)) (i32.const 2)))))))
      (global.set $round (i32.add (global.get $round) (i32.const 1)))
      (i32.store8 (i32.const 6) (select (i32.const 17) (i32.const 16) (i32.eq (global.get $round) (i32.const 6))))
      (select (f64.const 2) (f64.const 4) (f64.lt (local.get $index) (f64.const 0)))))`);
  const program = nativeProgram(
    wasm,
    { optimize: false },
    {
      text: readFileSync(join(import.meta.dirname, "native.c"), "utf8"),
      entries: { names: ["__npmCompatStandaloneBenchmark"] },
    },
  );
  t.after(program.remove);
  const timed = program.run();
  assert.equal(timed.status, 0, String(timed.stderr));
  checked(timed.stdout, true, "OK🌐");
  const verify = program.run(["verify"]);
  assert.equal(verify.status, 0, String(verify.stderr));
  assert.deepEqual(verify.stdout, Buffer.from("OK🌐".repeat(5) + "OK🌑" + "OK🌐".repeat(6) + "OK", "utf16le"));
  assert.throws(() => checkAnswers(verify.stdout, "OK🌐", "OK"), /round 6/);
});

test("native timing includes the final UTF-16 answer and all eight warm calls", () => {
  const original = "A🌐Z";
  const times = [90, 30, 20, 10, 1, 2, 3, 4, 5, 6, 7, 8];
  function encode(value, samples = times) {
    const row = { chars: 4, init: 1, peakKiB: 1024, times: samples };
    return Buffer.concat([Buffer.from(JSON.stringify(row) + "\n"), Buffer.from(value, "utf16le")]);
  }
  const row = checked(encode(original), true, original);
  assert.equal(row.firstMs, 90);
  assert.equal(row.warmMs, 4.5);
  assert.equal(row.lateMs, 6.5);
  assert.equal(row.totalMs, 186);
  assert.throws(() => checked(encode("A🌐X"), true, original));
  assert.throws(() => checked(encode(original, times.slice(1)), true, original));
  assert.throws(() => checked(encode(original, times.with(6, 0)), true, original));
});

test("each executable both precedes and follows each other once per block", () => {
  for (const n of [4, 6, 8]) {
    const keys = Array.from({ length: n }, (_, i) => i);
    const orders = keys.map((i) => order(keys, i));
    const edges = new Set();
    for (const seq of orders) {
      assert.equal(new Set(seq).size, n);
      for (let j = 1; j < n; j++) edges.add([seq[j - 1], seq[j]].join(","));
    }
    assert.equal(edges.size, n * (n - 1));
    for (const position of keys) assert.equal(new Set(orders.map((seq) => seq[position])).size, n);
  }
});

test("speed is the median of paired ratios and a partial block has no score", () => {
  function row(warmMs) {
    return { warmMs, lateMs: warmMs / 2, firstMs: 14, processMs: 90, peakKiB: 512, residualMs: 2 };
  }
  const keys = ["Node", "plain"];
  const groups = [
    [1, 1],
    [9, 3],
    [2, 1],
    [18, 30],
  ].map(([node, plain]) => ({ Node: row(node), plain: row(plain) }));
  const { plain } = summary(groups, keys);
  assert.equal(plain.vs.Node, 1.5);
  assert.equal(plain.lateMs, 1);
  assert.equal(plain.vsLate.Node, 1.5);
  assert.throws(() => summary(groups.slice(1), keys));
  delete groups[2].plain;
  assert.throws(() => summary(groups, keys));
});

test("bounded and file-backed LLVM inputs hash the same link units in order", async (t) => {
  const { nativeInputs } = await import("./build.mjs");
  const dir = scratch(t);
  const units = [
    ["program.ll", "; 🌐"],
    ["quick-2.ll.o", Uint8Array.of(0, 255, 128)],
    ["program-10.ll", "; later"],
    ["shared-bytes.ll", "; shared"],
    ["runtime.c", "int main() {}"],
  ];
  const expected = units.map(([name, data]) => [name, fingerprint(Buffer.from(data)).sha256]);
  function reported(entries) {
    const inputs = nativeInputs(true);
    for (const [name, data] of entries) inputs.onImmutableInput(name, data);
    return inputs;
  }
  const bounded = reported(units);
  for (const name of ["program.ll.o", "quick-2.ll.o", "shared-bytes.ll.o", "runtime.c.o"])
    writeFileSync(join(dir, name), "");
  assert.throws(() => bounded.finish(dir), /compiled link order/);
  writeFileSync(join(dir, "program-10.ll.o"), "");
  assert.deepEqual(Object.entries(bounded.finish(dir)), expected);
  assert.throws(() => reported(units.toReversed()).finish(dir), /compiled link order/);
  assert.throws(() => reported(units.slice(1)).finish(dir), /compiled link order/);
  assert.throws(() => bounded.onImmutableInput(...units[0]), /duplicate LLVM input/);

  for (const [name, data] of units) writeFileSync(join(dir, name), data);
  writeFileSync(join(dir, "quick-2.ll"), "; compiled once");
  writeFileSync(join(dir, "training"), "");
  const files = nativeInputs(false);
  assert.equal(files.onImmutableInput, undefined);
  assert.deepEqual(Object.entries(files.finish(dir)), expected);
  assert.throws(() => bounded.finish(dir), /temporary LLVM sources/);
  // An older compiler may silently ignore the callback and leave all the files.
  assert.throws(() => nativeInputs(true).finish(dir), /missing LLVM inputs/);
  writeFileSync(join(dir, "unexpected.ll"), "");
  assert.throws(() => nativeInputs(false).finish(dir), /unknown translation unit/);
});

test("the full graph includes the installed TypeScript compiler and the typed entry", async () => {
  const { fullProgram } = await import("./build.mjs");
  const graph = await fullProgram();
  assert.match(graph.files[graph.entry], /__npmCompatStandaloneBenchmark/);
  assert(
    Object.values(graph.files).some(
      (text) => text.includes("ts.getPreEmitDiagnostics") || text.includes(".getPreEmitDiagnostics(program)"),
    ),
  );
});

test("reject fixture results and differences in resolved input, toolchain, budget or compile options", () => {
  const native = {
    system: "aarch64",
    tool: { compiler: "clang", version: "22" },
    maxTrainingBodyBytes: 32 * 1024 * 1024,
  };
  const options = { target: "linear", laneWidth: "open" };
  const files = { "entry.js": 'import "dep"', "a.js": "export {}", "b.js": "export {}" };
  const resolved = (dep) => workerInput({ files, projectResolutions: { "entry.js": { dep } } }, options);
  const graph = resolved("a.js");
  const other = resolved("b.js");
  assert.equal(graph.bytes, other.bytes);
  const real = { fixture: false, native, options, graph };
  const pinned = (fixedRankSha256) => ({ ...real, training: { graph, fixedRankSha256 } });
  requireMatchingBuilds([real, pinned(), pinned("a"), pinned("a")]);
  assert.throws(() => requireMatchingBuilds([real, { ...real, graph: other }]), /resolved worker inputs/);
  assert.throws(() => requireMatchingBuilds([real, { ...real, training: { graph: other } }]), /field training graph/);
  for (const invalid of [undefined, { ...graph, bytes: 0 }, { ...graph, sha256: "bad" }])
    assert.throws(() => requireMatchingBuilds([{ ...real, graph: invalid }]), /invalid graph/);
  assert.throws(() => requireMatchingBuilds([real, pinned("a"), pinned("b")]), /different fixed/);
  for (const mismatch of [
    { fixture: true },
    { options: { target: "linear" } },
    { native: { ...native, tool: { compiler: "clang", version: "21" } } },
    { native: { ...native, maxTrainingBodyBytes: 256 } },
  ]) {
    assert.throws(() => requireMatchingBuilds([real, { ...real, ...mismatch }]));
  }
});

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "js2-checker-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("only explicit field training inputs accept a fixed manifest", () => {
  const sha = "a".repeat(64);
  const flag = "--fixed-rank=" + sha;
  assert.equal(buildInputs("build", ["out"]).fixedRankSha256, undefined);
  assert.throws(() => buildInputs("rank", ["out", "rank", flag]));
  assert.throws(() => buildInputs("resume", ["out"]));
  for (const mode of ["build", "fixture", "resume", "fixture-resume", "rebuild", "fixture-rebuild"]) {
    const again = mode.endsWith("rebuild");
    const prefix = again || mode.endsWith("resume") ? ["out", "prior"] : ["out"];
    if (again) assert.throws(() => buildInputs(mode, ["out"]));
    const inputs = buildInputs(mode, [...prefix, "rank", flag]);
    assert.equal(inputs.fixedRankSha256, sha);
    assert.equal(inputs.trainingDir, resolve("rank"));
    assert.equal(inputs.rebuild, again);
    assert.equal(inputs.resume, prefix[1] && resolve(prefix[1]));
    for (const args of [
      [flag],
      [flag, "rank"],
      [...prefix, flag],
      [...prefix, "rank", flag.slice(1)],
      [...prefix, "rank", flag + "a"],
      [...prefix, "rank", flag, flag],
      [...prefix, ""],
    ])
      assert.throws(() => buildInputs(mode, args));
  }
});

test("field training replays one validated run and rejects mixed evidence", { timeout: 180000 }, async (t) => {
  const { hash } = await import("node:crypto");
  const { compileModule, checkWasm } = await import("./build.mjs");
  const { replay } = await import("./run.mjs");
  const dir = scratch(t);
  const order = { schema: "wasmgc-field-order-v1", layouts: [], wideFields: "instrument" };
  const result = await compileModule(dir, "OK🌐", true, order);
  assert.deepEqual(result.profile.wideFields.slice().sort(), ["x", "y"]);
  const bytes = readFileSync(join(dir, "raw.wasm"));
  const identity = { fixture: true, commit: "a".repeat(40), host: { cpu: "m" }, sources: { driver: "1" } };
  const artifacts = { "raw.wasm": { bytes: bytes.length, sha256: hash("sha256", bytes) } };
  const save = (profile) =>
    writeFileSync(join(dir, "fields.json"), JSON.stringify({ identity, artifacts, graph: result.graph, profile }));
  save(result.profile);
  assert.deepEqual((await replay(dir, identity, "OK🌐")).profile, result.profile);
  await assert.rejects(checkWasm(bytes, "OK🌐"), /instrumentation/);
  await assert.rejects(checkWasm(bytes, "OK🌐", true, "NO🌐"), /Wasm result/);
  await assert.rejects(replay(dir, identity, "NO🌐"), /Wasm result/);
  await assert.rejects(replay(dir, { ...identity, commit: "changed" }, "OK🌐"), /identical compiler/);
  const consumer = { ...identity, commit: "b".repeat(40) };
  const pin = () => hash("sha256", readFileSync(join(dir, "fields.json")));
  const fixed = pin();
  const training = await replay(dir, consumer, "OK🌐", fixed);
  assert.equal(training.fixedRankSha256, fixed);
  assert.deepEqual(training.identity, identity);
  assert.deepEqual(training.profile, result.profile);
  // A matching graph reaches the absent checkpoint. A changed one must fail earlier.
  const retry = (graph) =>
    compileModule(dir, "OK🌐", true, training.profile, {
      resume: dir,
      training: { ...training, graph },
      identity: consumer,
    });
  await assert.rejects(retry(training.graph), { code: "ENOENT", path: join(dir, "checkpoint.json") });
  for (const graph of [undefined, { ...training.graph, sha256: "changed" }])
    await assert.rejects(retry(graph), /field training graph/);
  for (const changes of [{ fixture: false }, { host: {} }, { sources: {} }])
    await assert.rejects(replay(dir, { ...consumer, ...changes }, "OK🌐", fixed), /inputs and host/);
  await assert.rejects(replay(dir, consumer, "NO🌐", fixed), /Wasm result/);
  save({ ...result.profile, wideFields: ["changed"] });
  await assert.rejects(replay(dir, consumer, "OK🌐", fixed), /wrong field training manifest/);
  await assert.rejects(replay(dir, consumer, "OK🌐", pin()), assert.AssertionError);
  await assert.rejects(replay(dir, identity, "OK🌐"), assert.AssertionError);
  writeFileSync(join(dir, "raw.wasm"), bytes.subarray(1));
  await assert.rejects(replay(dir, identity, "OK🌐"), /module changed/);
  await assert.rejects(replay(dir, consumer, "OK🌐", pin()), /module changed/);
});

test("parallel LLVM training is opt-in and rejects invalid limits before code generation", async () => {
  const { requestedJobs } = await import("./build.mjs");
  assert.equal(requestedJobs(undefined), undefined);
  assert.equal(requestedJobs("3"), 3);
  assert.equal(requestedJobs("2", ".tmp/objects"), 2);
  assert.equal(requestedJobs("2", ".tmp/objects", "1"), 2);
  assert.throws(() => requestedJobs(undefined, undefined, "1"), /JS2_LLVM_JOBS/);
  for (const invalid of ["", "0", "true", "2", " 1"])
    assert.throws(() => requestedJobs("2", undefined, invalid), /JS2_LLVM_BOUNDED_INPUTS/);
  assert.throws(() => requestedJobs(undefined, ".tmp/objects"), /JS2_LLVM_JOBS/);
  assert.throws(() => requestedJobs("2", "  "), /JS2_LLVM_OBJECTS/);
  for (const value of ["", "0", "-3", "1.5", "3x", " 2", "9007199254740992"])
    assert.throws(() => requestedJobs(value), /JS2_LLVM_JOBS/);
});

function rankedCheckpoint(t) {
  const dir = scratch(t);
  const identity = { fixture: true, commit: "a", host: { cpu: "m" }, sources: { harness: "v1" } };
  const training = { profile: { wideFields: ["y", "x"] }, fixedRankSha256: "a".repeat(64) };
  const program = { files: { "a.mjs": "export default 1" }, resolutions: new Map([["a", "a.mjs"]]) };
  const options = { target: "linear", fieldOrderProfile: training.profile };
  const tool = { compiler: "clang", version: "22" };
  const settings = { target: "linear" };
  training.graph = workerInput(program, settings);
  const completed = { options: settings, graph: training.graph, graphFiles: 1 };
  const inputs = () => checkpointInputs({ identity, training }, program, options, "OK🌐", tool);
  const original = inputs();
  const metrics = { graphMs: 1, compilerProcessMs: 3, compileMs: 2, abortSites: 0 };
  const binary = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
  const raw = join(dir, "raw.wasm");
  const manifest = join(dir, "checkpoint.json");
  const resume = (input = original) => readCheckpoint(dir, input);
  writeFileSync(raw, binary);
  return { dir, program, options, inputs, original, completed, metrics, binary, raw, manifest, resume };
}

test("only the exact interrupted Linear compile can feed a retry", (t) => {
  const { dir, program, options, inputs, original, metrics, binary, raw, manifest, resume } = rankedCheckpoint(t);
  const { identity, training, tool } = original;
  assert.throws(() => resume(), { code: "ENOENT" });
  saveCheckpoint(dir, original, binary, metrics);
  assert.throws(() => saveCheckpoint(dir, original, binary, metrics), { code: "EEXIST" });
  assert.deepEqual(resume(inputs()), { binary, ...metrics });
  for (const mismatch of [
    { ...original, identity: { ...identity, fixture: false } },
    { ...original, identity: { ...identity, commit: "b" } },
    { ...original, identity: { ...identity, host: { cpu: "n" } } },
    { ...original, identity: { ...identity, sources: {} } },
    { ...original, tool: { ...tool, version: "21" } },
    { ...original, training: null },
    { ...original, training: { ...training, fixedRankSha256: "f".repeat(64) } },
    checkpointInputs({ identity, training }, program, options, "NO🌐", tool),
    checkpointInputs({ identity, training }, program, { target: "linear" }, "OK🌐", tool),
  ])
    assert.throws(() => resume(mismatch), /inputs changed/);
  program.resolutions.clear();
  assert.throws(() => resume(inputs()), /inputs changed/);
  writeFileSync(raw, binary.subarray(1));
  assert.throws(() => resume(), /module or metrics changed/);
  writeFileSync(raw, binary);
  const record = JSON.parse(readFileSync(manifest));
  writeFileSync(manifest, JSON.stringify({ ...record, metrics: { ...metrics, compileMs: 1 } }));
  assert.throws(() => resume(), /module or metrics changed/);
  writeFileSync(manifest, "{");
  assert.throws(() => resume(), SyntaxError);
});

test("rebuild needs a matching completed pair and the original field ranking", (t) => {
  const { dir, original, completed, metrics, binary, raw, resume } = rankedCheckpoint(t);
  const { identity, training, tool } = original;
  const module = saveCheckpoint(dir, original, binary, metrics);
  const repeat = () => readCheckpoint(dir, original, completed);
  assert.throws(repeat, { code: "ENOENT", path: join(dir, "build.json") });
  const put = (changes) => writeFileSync(join(dir, "build.json"), JSON.stringify(changes));
  put({});
  assert.throws(() => resume(), /already built/);
  assert.throws(repeat, /completed build changed/);
  const artifacts = { "raw.wasm": module };
  for (const name of ["plain", "trained"]) {
    writeFileSync(join(dir, name), name);
    artifacts[name] = fingerprint(Buffer.from(name));
  }
  assert.notDeepEqual(training.graph, original.worker);
  const done = { ...identity, ...metrics, ...completed, training, artifacts, native: { tool } };
  put(done);
  assert.deepEqual(repeat(), { binary, ...metrics });
  assert.throws(() => resume(), /already built/);
  for (const mismatch of [
    { commit: "stale" },
    { fixture: false },
    { host: {} },
    { sources: {} },
    { training: undefined },
    { native: {} },
    { compileMs: 42 },
    { graph: original.worker },
    { options: {} },
    { graphFiles: 2 },
    { artifacts: {} },
  ]) {
    put({ ...done, ...mismatch });
    assert.throws(repeat, /completed/);
  }
  put(done);
  for (const name of ["plain", "trained"]) {
    rmSync(join(dir, name));
    assert.throws(repeat, { code: "ENOENT", path: join(dir, name) });
    writeFileSync(join(dir, name), "wrong");
    assert.throws(repeat, /completed artifacts changed/);
    writeFileSync(join(dir, name), name);
  }
  assert.throws(() => readCheckpoint(dir, { ...original, training: null }, completed), /inputs changed/);
  writeFileSync(raw, binary.subarray(1));
  assert.throws(repeat, /module or metrics changed/);
});
