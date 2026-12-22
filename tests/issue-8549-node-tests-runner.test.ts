// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8549 — the runner of Node's own tests: which modules a program needs, what a clean finish cannot show, the
// verdicts, the reviewed out-of-scope list, the seeded sample, the figures and the pinned checkout. Small fixtures,
// no network and no compile.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { doneFiles, runPool } from "../scripts/ir-census/pool.mts";
import { OUT_OF_SCOPE, outOfScopeReason, sampleFiles, testFiles } from "../scripts/node-tests/corpus.mts";
import { checkoutProblem, git } from "../scripts/node-tests/fetch.mjs";
import { loadTestGraph } from "../scripts/node-tests/graph.mts";
import { renderSummary, type Row, summarize } from "../scripts/node-tests/summary.mts";
import { lostVerdict, verdictOf } from "../scripts/node-tests/verdict.mts";
import { REPO_ROOT } from "./helpers/repo-paths.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A directory holding `files`. */
function checkout(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "js2-node-tests-"));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
}

/** What the runner knows of `main.js` before compiling it. */
function graphOf(files: Record<string, string>) {
  const root = checkout(files);
  return loadTestGraph(join(root, "main.js"), root);
}

const observed = { missingModules: [], conditionalModules: [], unverified: [] };

describe("#8549 modules a test needs", () => {
  it("lists what every load needs in evaluation order, across the files it loads", () => {
    const { missingModules, conditionalModules, graph, entryKey } = graphOf({
      "main.js": "const common = require('./common');\nconst fs = require('node:fs');\nconst path = require('path');",
      "common/index.js": "const assert = require('assert');\nmodule.exports = { assert };",
    });
    expect(missingModules).toEqual(["assert", "fs", "path"]);
    expect(conditionalModules).toEqual([]);
    expect(Object.keys(graph.files).sort()).toEqual(["./common/index.js", "./main.js"]);
    expect(entryKey).toBe("./main.js");
  });

  it("keeps apart a module only a function, a branch or a try needs, and counts an unknown one", () => {
    const { missingModules, conditionalModules } = graphOf({
      "main.js": [
        "function f() { return require('os'); }",
        "if (globalThis.x) require('cluster');",
        "try { require('zlib'); } catch {}",
        "require(name);",
        "require('assert');",
      ].join("\n"),
    });
    expect(missingModules).toEqual(["(computed specifier)", "assert"]);
    expect(conditionalModules).toEqual(["os", "cluster", "zlib"]);
  });

  it("takes a module as always needed when a function reaches its file first", () => {
    const { missingModules, conditionalModules } = graphOf({
      "main.js": "function f() { require('./dep'); }\nrequire('./dep');",
      "dep.js": "require('net');",
    });
    expect(missingModules).toEqual(["net"]);
    expect(conditionalModules).toEqual([]);
  });

  it("names a missing file, and takes no npm package from outside the checkout", () => {
    const { missingModules } = graphOf({ "main.js": "import './gone.js';\nimport 'typescript';\nimport 'assert';" });
    expect(missingModules).toEqual(["./gone.js", "typescript", "assert"]);
  });
});

describe("#8549 what a clean finish cannot show", () => {
  it.each([
    ["process.on('exit', () => {});", "exit listeners"],
    ["globalThis.process.once('beforeExit', f);", "exit listeners"],
    ["process.exitCode = 1;", "exit status"],
    ["process.exit(1);", "exit status"],
    ["Promise.reject(1);", "rejection"],
    ["async function f() { throw 1; }\nf();", "rejection"],
    ["f().then(g);", "rejection"],
    ["import('./main.js');", "rejection"],
    ["setTimeout(() => { throw 1; }, 0);", "event loop"],
  ])("%s", (source, reason) => {
    const { unverified } = graphOf({ "main.js": source });
    expect(unverified.join()).toContain(reason);
    expect(verdictOf({ ...observed, unverified })).toMatchObject({
      status: "fail",
      reason: expect.stringContaining("finished, but unverified"),
    });
  });

  it("covers a listener the test only loads (common.mustCall)", () => {
    const { unverified } = graphOf({
      "main.js": "const { mustCall } = require('./common');\nmustCall(() => {});",
      "common.js": "exports.mustCall = (f) => { process.on('exit', check); return f; };",
    });
    expect(unverified.join()).toContain("exit listeners");
  });

  it("leaves a synchronous program without these alone", () => {
    const { unverified } = graphOf({ "main.js": "process.on('warning', f);\nif (1 + 1 !== 2) throw new Error('x');" });
    expect(unverified).toEqual([]);
  });
});

describe("#8549 verdicts", () => {
  it("passes only a finished program with nothing missing or unseen", () => {
    expect(verdictOf(observed)).toEqual({ status: "pass" });
  });

  it("puts a missing module before the compiler's refusal, even where nothing used it", () => {
    const missing = { ...observed, missingModules: ["assert", "fs"] };
    expect(verdictOf(missing)).toEqual({ status: "compile-refusal", reason: "module not provided: assert" });
    expect(verdictOf({ ...missing, refusal: "other" }).reason).toBe("module not provided: assert");
    expect(verdictOf({ ...observed, conditionalModules: ["os"] })).toEqual({
      status: "compile-refusal",
      reason: "module not provided: os",
    });
  });

  it("names the refusal, the error and the lost child", () => {
    expect(verdictOf({ ...observed, refusal: "no plan" })).toEqual({ status: "compile-refusal", reason: "no plan" });
    expect(verdictOf({ ...observed, thrown: "Error: x", unverified: ["y"] })).toEqual({
      status: "fail",
      reason: "Error: x",
    });
    expect(lostVerdict("timeout").status).toBe("timeout");
    expect(lostVerdict("exited").status).toBe("compile-refusal");
  });
});

describe("#8549 corpus", () => {
  it("takes Node's test files and nothing else", () => {
    const root = checkout({
      "test/parallel/test-b.js": "",
      "test/parallel/test-a.mjs": "",
      "test/parallel/parallel.status": "",
      "test/es-module/test-c.cjs": "",
      "test/es-module/helper.js": "",
    });
    expect(testFiles(root)).toEqual(["parallel/test-a.mjs", "parallel/test-b.js", "es-module/test-c.cjs"]);
  });

  it("samples by seed, and a larger sample keeps the smaller one", () => {
    const files = Array.from({ length: 100 }, (_, i) => `parallel/test-${i}.js`);
    const ten = sampleFiles(files, 10, "s");
    expect(ten).toHaveLength(10);
    expect(sampleFiles([...files].reverse(), 10, "s")).toEqual(ten);
    expect(sampleFiles(files, 20, "s")).toEqual(expect.arrayContaining(ten));
    expect(sampleFiles(files, 10, "other")).not.toEqual(ten);
  });

  it("puts a file out of scope only through a listed prefix, each with a reason", () => {
    expect(outOfScopeReason("parallel/test-cluster-basic.js")).toContain("cluster");
    expect(outOfScopeReason("parallel/test-fs-mkdir.js")).toBeUndefined();
    for (const rule of OUT_OF_SCOPE) {
      expect(rule.prefix).toMatch(/^(parallel|es-module)\/test-/);
      expect(rule.reason).toMatch(/^(cluster|worker_threads|inspector|native addons): \S/);
    }
  });
});

describe("#8549 figures", () => {
  it("shows both denominators, unmeasured files and the counted reasons", () => {
    const rows = [
      { file: "a", status: "pass" },
      { file: "b", status: "compile-refusal", reason: "module not provided: assert", missingModules: ["assert", "fs"] },
      { file: "c", status: "compile-refusal", reason: "module not provided: assert", missingModules: ["assert"] },
      { file: "d", status: "out-of-scope", reason: "cluster" },
      { file: "e", status: "threw" },
      { file: "elsewhere", status: "pass" },
    ] as unknown as Row[];
    const summary = summarize(["a", "b", "c", "d", "e", "f"], rows);
    expect(summary).toMatchObject({
      files: 6,
      inScope: 5,
      unmeasured: 2,
      passRateAll: "1/6 (16.7 %)",
      passRateInScope: "1/5 (20.0 %)",
      refusalReasons: [["module not provided: assert", 2]],
      missingModules: [
        ["assert", 2],
        ["fs", 1],
      ],
    });
    expect(renderSummary(summary)).toContain("pass, in scope:   1/5 (20.0 %)");
  });
});

describe("#8549 pinned checkout", () => {
  it("accepts only the pinned commit, unmodified", () => {
    const root = checkout({ "test.js": "1;" });
    expect(checkoutProblem(root, "x")).toContain("no checkout");
    git(root, "init", "-q");
    git(root, "add", ".");
    git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "t");
    const commit = git(root, "rev-parse", "HEAD");
    expect(checkoutProblem(root, commit)).toBeUndefined();
    expect(checkoutProblem(root, "0".repeat(40))).toContain("not 0000");
    writeFileSync(join(root, "test.js"), "2;");
    expect(checkoutProblem(root, commit)).toContain("modified");
  });
});

describe("#8549 pool", () => {
  it("replaces the child after each file, records a lost one with the caller's row, and resumes", async () => {
    const root = checkout({
      "files.txt": "ok1\ndies\nhangs\nok2\n",
      "child.mjs": [
        "import { writeSync } from 'node:fs';",
        "import { createInterface } from 'node:readline';",
        "for await (const file of createInterface({ input: process.stdin })) {",
        "  if (file === 'dies') process.exit(1);",
        "  if (file !== 'hangs') writeSync(3, JSON.stringify({ file, pid: process.pid }) + '\\n');",
        "}",
      ].join("\n"),
    });
    const out = join(root, "out.jsonl");
    writeFileSync(out, `${JSON.stringify({ file: "ok2" })}\n`);
    await runPool({
      files: join(root, "files.txt"),
      out,
      jobs: 1,
      timeoutMs: 3000,
      child: [join(root, "child.mjs")],
      cwd: REPO_ROOT,
      recycleAfter: 1,
      lostRow: (file, loss) => ({ file, loss }),
    });
    expect([...doneFiles(out)].sort()).toEqual(["dies", "hangs", "ok1", "ok2"]);
    const rows = readFileSync(out, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(rows.filter((row) => row.loss)).toEqual([
      { file: "dies", loss: "exited" },
      { file: "hangs", loss: "timeout" },
    ]);
  });
});
