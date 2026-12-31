// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checked, order, reference, requireMatchingBuilds, summary } from "./run.mjs";

test("the pinned compiler produces Build 418's diagnostic summary and emitted JS", () => {
  const { text, row } = reference();
  assert.equal(row.chars, 21738);
  assert.match(text, /^40 2322 530 .* 2322 25905 .*\nexport class Store0 /);
  assert(text.includes("export var Level39;"));
});

test("Bun AOT requires a matching build ID in the executable", async () => {
  const { bunAotCommand, bunBuildId } = await import("./run.mjs");
  const caller = new URL("./measure.mjs", import.meta.url);
  const { fileURLToPath } = await import("node:url");
  const out = "results with spaces/bun-aot";
  assert.deepEqual(bunAotCommand(out), ["build", "--compile", "--aot", fileURLToPath(caller), "--outfile", out]);
  const id = "9f839b141e458fe3df52517e16c1b79f";
  const log = "   build id  " + id + "\n";
  const executable = Buffer.concat([Buffer.from("prefix"), Buffer.from(id, "hex")]);
  assert.equal(bunBuildId(log, executable), id);
  for (const invalid of ["bundle only", log + log, "build id 1234"])
    assert.throws(() => bunBuildId(invalid, executable), /one Bun AOT build ID/);
  assert.throws(() => bunBuildId(log, Buffer.from(log)), /missing from executable/);
});

test(
  "Bun AOT checks and emits the same complete TypeScript program as Node",
  {
    skip: process.env.JS2_TEST_BUN_AOT !== "1",
    timeout: 240000,
  },
  async (t) => {
    const { buildBunAot } = await import("./run.mjs");
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { execFileSync } = await import("node:child_process");
    const dir = mkdtempSync(join(tmpdir(), "js2-bun-aot-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const { text } = reference();
    const build = buildBunAot(dir);
    const row = checked(execFileSync(join(dir, "bun-aot"), [], { timeout: 60000 }), false, text);
    assert.equal(row.version, build.bunVersion);
    assert.equal(row.chars, 21738);
    t.diagnostic(JSON.stringify(build));
  },
);

test("native answers include every UTF-16 code unit and all eight warm calls", () => {
  const original = "A🌐Z";
  const times = [90, 30, 20, 10, 1, 2, 3, 4, 5, 6, 7, 8];
  function encode(value, samples = times) {
    const row = { chars: 4, init: 1, peakKiB: 1024, times: samples };
    return Buffer.concat([Buffer.from(JSON.stringify(row) + "\n"), Buffer.from(value, "utf16le")]);
  }
  const row = checked(encode(original), true, original);
  assert.equal(row.firstMs, 90);
  assert.equal(row.warmMs, 4.5);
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
    return { warmMs, firstMs: 14, processMs: 90, peakKiB: 512, residualMs: 2 };
  }
  const keys = ["Node", "plain"];
  const groups = [
    [1, 1],
    [9, 3],
    [2, 1],
    [18, 30],
  ].map(([node, plain]) => ({ Node: row(node), plain: row(plain) }));
  assert.equal(summary(groups, keys).plain.vs.Node, 1.5);
  assert.throws(() => summary(groups.slice(1), keys));
  delete groups[2].plain;
  assert.throws(() => summary(groups, keys));
});

test("plain LLVM input order includes the exact reused object and the shared runtime", async () => {
  const { controlInputs } = await import("./build.mjs");
  const names = [
    "program-10.ll",
    "quick-2.ll",
    "runtime.c",
    "program.ll",
    "training",
    "shared-bytes.ll",
    "quick-2.ll.o",
  ];
  assert.deepEqual(controlInputs(names), [
    "program.ll",
    "quick-2.ll.o",
    "program-10.ll",
    "shared-bytes.ll",
    "runtime.c",
  ]);
  assert.throws(() => controlInputs([...names, "unexpected.ll"]));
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

test("reject fixture results and differences in toolchain, budget or compile options", () => {
  const native = {
    system: "aarch64",
    tool: { compiler: "clang", version: "22" },
    maxTrainingBodyBytes: 32 * 1024 * 1024,
  };
  const real = { fixture: false, native, options: { target: "linear", laneWidth: "open" } };
  requireMatchingBuilds([real, structuredClone(real)]);
  for (const mismatch of [
    { fixture: true },
    { options: { target: "linear" } },
    { native: { ...native, tool: { compiler: "clang", version: "21" } } },
    { native: { ...native, maxTrainingBodyBytes: 256 } },
  ]) {
    assert.throws(() => requireMatchingBuilds([real, { ...real, ...mismatch }]));
  }
});
