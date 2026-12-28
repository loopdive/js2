// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const gate = "diff-test-gate.ts";
const optimize = "diff-test-optimize-gate.ts";
const baseline = "diff-test-baseline.json";
const normal = "diff-test.json";
const optimized = "diff-test-optimize.json";
const a = { file: "a.js", outcome: "match" };
const b = { file: "nested/b.js", outcome: "match" };
const mismatch = { ...a, outcome: "mismatch" };

function report(...results) {
  const count = (outcome) => results.filter((r) => r.outcome === outcome).length;
  return {
    generatedAt: new Date().toISOString(),
    total: results.length,
    match: count("match"),
    mismatch: count("mismatch"),
    results,
  };
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "js2-diff-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const corpus = join(root, "tests/differential/corpus");
  const results = join(root, "benchmarks/results");
  mkdirSync(join(corpus, "nested"), { recursive: true });
  for (const { file } of [a, b]) writeFileSync(join(corpus, file), "");
  mkdirSync(results, { recursive: true });
  mkdirSync(join(root, "scripts"));
  for (const script of [gate, optimize, "diff-test-report.ts"]) {
    copyFileSync(new URL(script, import.meta.url), join(root, "scripts", script));
  }
  const write = (file, value) => writeFileSync(join(results, file), JSON.stringify(value));
  for (const file of [baseline, normal, optimized]) write(file, report(a, b));
  return {
    write,
    read: () => readFileSync(join(results, baseline), "utf8"),
    run(script, code, pattern, ...args) {
      const r = spawnSync(process.execPath, ["--experimental-strip-types", join(root, "scripts", script), ...args], {
        encoding: "utf8",
      });
      const log = r.stdout + r.stderr;
      assert.equal(r.status, code, log);
      assert.match(log, pattern);
      if (code !== 0) assert.doesNotMatch(log, /Safe to merge/);
    },
  };
}

test("both gates reject incomplete, duplicate, contradictory and unknown results", (t) => {
  const { write, run } = fixture(t);
  for (const [script, file] of [
    [gate, normal],
    [optimize, optimized],
  ]) {
    write(normal, report(a, b));
    run(script, 0, /Safe to merge/);
    write(file, report(mismatch, b));
    run(script, 1, /a\.js: match → mismatch/);
    for (const [input, message] of [
      [report(), /nonempty/],
      [report(a), /missing result: nested\/b.js/],
      [report(a, a), /duplicate result/],
      [report(a, b, { ...a, file: "extra.js" }), /outside corpus/],
      [{ ...report(a, b), total: 3 }, /declared length/],
      [{ ...report(a, b), match: 1 }, /incorrect match count/],
      [{ ...report(a, b), malformed_wasm: 1 }, /incorrect malformed_wasm count/],
      [report(a, { ...b, match: false }), /contradictory/],
      [report(a, { ...b, outcome: "unknown" }), /invalid file or outcome/],
    ]) {
      write(file, input);
      run(script, 2, message);
    }
  }
});

test("matching omissions never pass or replace a baseline, even with --force", (t) => {
  const { write, read, run } = fixture(t);
  const old = read();
  write(normal, report(a));
  write(optimized, report(a));
  run(optimize, 2, /missing result/);
  run(gate, 2, /missing result/, "--update", "--force");
  assert.equal(read(), old);
  write(normal, report(a, b));
  write(baseline, report());
  run(gate, 2, /nonempty/);
});

test("the past corpus may differ and a complete refresh records the new files", (t) => {
  const { write, read, run } = fixture(t);
  write(baseline, report(a, { ...b, file: "retired.js" }));
  run(gate, 0, /New corpus files: 1/);
  run(gate, 0, /baseline: updated/, "--update");
  assert.deepEqual(JSON.parse(read()).results, [a, b]);
  write(baseline, { ...report(a, b), generatedAt: "2000-01-01T00:00:00Z" });
  write(normal, report(mismatch, b));
  run(gate, 0, /STALE baseline/);
});

test("an optimized invalid binary is a regression even from a mismatch", (t) => {
  const { write, run } = fixture(t);
  write(normal, report(mismatch, b));
  write(optimized, report({ ...a, outcome: "malformed_wasm" }, b));
  run(optimize, 1, /mismatch → malformed_wasm/);
});
