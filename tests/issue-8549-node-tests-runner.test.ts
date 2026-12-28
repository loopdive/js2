// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8549 — the runner of Node's own tests: which modules a program needs, what a clean finish cannot show, the
// verdicts, the reviewed out-of-scope list, the seeded sample, the figures, the pinned checkout and the resumed run.
// Small fixtures and no network; "against Node" compiles them and compares with the installed Node's exit code.

import { type ChildProcess, fork, spawnSync } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { readRows, retainRows, runPool } from "../scripts/ir-census/pool.mts";
import { listedFiles, OUT_OF_SCOPE, outOfScopeReason, sampleFiles, testFiles } from "../scripts/node-tests/corpus.mts";
import { checkoutProblem, fetchPinned, git } from "../scripts/node-tests/fetch.mjs";
import { NodeLibrary } from "../scripts/node-lib/lib-source.mts";
import { loadTestGraph } from "../scripts/node-tests/graph.mts";
import { claimOutput, treeIdentity } from "../scripts/node-tests/identity.mts";
import { renderSummary, type Row, summarize } from "../scripts/node-tests/summary.mts";
import { isMeasured, lostVerdict, verdictOf } from "../scripts/node-tests/verdict.mts";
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

/** Commits everything in `root`, a repository from then on, and returns the commit. */
function commitAll(root: string): string {
  git(root, "init", "-q");
  git(root, "add", ".");
  // The throwaway fixture must work even when the developer signs real commits.
  git(
    root,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.com",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "-m",
    "t",
  );
  return git(root, "rev-parse", "HEAD");
}

/** What the runner knows of `main.js` before compiling it. */
function graphOf(files: Record<string, string>) {
  const root = checkout(files);
  return loadTestGraph(join(root, "main.js"), root, new NodeLibrary(root));
}

/** Node's `lib/` in a few lines, so that the runner takes these modules for ones it can provide. */
const LIBRARY = {
  "lib/internal/per_context/primordials.js": `'use strict';
const { apply, bind, call } = Function.prototype;
const uncurryThis = bind.bind(call);
primordials.uncurryThis = uncurryThis;
const applyBind = bind.bind(apply);
primordials.applyBind = applyBind;
const varargsMethods = [];`,
  "lib/process.js": "module.exports = process;",
  "lib/path.js": "exports.sep = '/';",
  "lib/test.js": "exports.test = () => {};",
  "lib/internal/events/symbols.js": "",
  "lib/events.js": "exports.once = async (emitter) => { emitter.once(); };",
  "lib/timers.js": "exports.later = () => queueMicrotask(() => internalBinding('timers'));",
  "lib/internal/process/per_thread.js": "",
  "lib/cluster.js": "module.exports = require(`internal/cluster/${process.env.NODE_UNIQUE_ID}`);",
  "lib/punycode.js": "process.binding('deprecated');",
  "lib/wasi.js": "if (process.title !== undefined) exports.WASI = class {};",
  "lib/util.js": "exports.inspector = () => process.features.inspector;",
  "lib/internal/util/comparisons.js": "",
  "lib/internal/process/warning.js": "",
};

const observed = { missingModules: [], conditionalModules: [], unverified: [] };

describe("#8549 modules a test needs", () => {
  it("lists what every load needs in evaluation order, across the files it loads", () => {
    const { missingModules, conditionalModules, script, sources } = graphOf({
      "main.js": "const common = require('./common');\nconst fs = require('node:fs');\nconst path = require('path');",
      "common/index.js": "const assert = require('assert');\nmodule.exports = { assert };",
    });
    expect(missingModules).toEqual(["assert", "fs", "path"]);
    expect(conditionalModules).toEqual([]);
    expect(sources.map((file) => basename(file))).toEqual(["main.js", "index.js"]);
    // The Prepared path has no CommonJS loader, so the program is one script that brings one (#8802).
    const { files, entryKey } = script!.whole();
    expect(Object.keys(files)).toEqual([entryKey]);
  });

  it("compiles the files of an ES module graph as they are", () => {
    const { linked } = graphOf({ "main.js": "import './dep.js';", "dep.js": "export {};" });
    expect(linked!.files).toEqual({ "./main.js": "import './dep.js';", "./dep.js": "export {};" });
    expect(linked!.entryKey).toBe("./main.js");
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

  it("takes a file only where Node's require finds it", () => {
    const { missingModules } = graphOf({ "main.js": "require('./a.ts');\nrequire('./b');", "a.js": "", "b.js": "" });
    expect(missingModules).toEqual(["./a.ts"]);
  });

  it("names a missing file, and takes no npm package from outside the checkout", () => {
    const { missingModules } = graphOf({ "main.js": "import './gone.js';\nimport 'typescript';\nimport 'assert';" });
    expect(missingModules).toEqual(["./gone.js", "typescript", "assert"]);
  });
});

describe("#8802 Node modules a test gets", () => {
  const graph = (main: string, files: Record<string, string> = {}) =>
    graphOf({ ...LIBRARY, "x.mjs": "export const a = 1;", ...files, "main.js": main });

  it("gives a script one that loads, and no other", () => {
    expect(graph("require('path');\nrequire('node:util');\nrequire('node:test');").missingModules).toEqual([]);
    const lacking = ["process", "node:process", "cluster", "punycode", "wasi", "assert"];
    const { missingModules } = graph(lacking.map((name) => `require('${name}');`).join("\n"));
    expect(missingModules).toEqual(["cluster", "punycode", "wasi", "assert"]);
  });

  it("gives an ES module graph none, in evaluation order", () => {
    const { missingModules, conditionalModules } = graph(
      "require('path');\nrequire('assert');\nrequire('./x.mjs');\nfunction f() { require('util'); }",
    );
    expect(missingModules).toEqual(["path", "assert"]);
    expect(conditionalModules).toEqual(["util"]);
  });

  it("keeps a module missing that an import() names beside its require", () => {
    expect(graph("require('path');\nimport('path');").missingModules).toEqual(["path"]);
    expect(graph("import('path');\nrequire('path');").missingModules).toEqual(["path"]);
  });

  it("covers what the library can leave unseen, also a gap in a microtask", () => {
    expect(graph("require('path');").unverified).toEqual([]);
    expect(graph("require('events');").unverified.join()).toContain("rejection");
    expect(graph("require('timers').later();").unverified.join()).toContain("event loop");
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
    ["for await (const x of [{ then() { throw 1; } }]) {}", "rejection"],
    ["{ await using x = f(); }", "rejection"],
    ["Array.fromAsync(x);", "rejection"],
    ["(0, eval)('Promise.reject(1)');", "from a string"],
    ["new Function('Promise.reject(1)')();", "from a string"],
    ["(() => 1).constructor('Promise.reject(1)')();", "from a string"],
    ["const F = (() => 1).constructor;\nF('Promise.reject(1)')();", "from a string"],
    ["new ((() => 1)['constructor'])('Promise.reject(1)');", "from a string"],
    ["const { constructor: F } = () => 1;", "from a string"],
    ["globalThis['eval']('Promise.reject(1)');", "from a string"],
    ["import './main.js';", "links of ES modules"],
    ["export { x } from './main.js';", "links of ES modules"],
    ["if (typeof process !== 'undefined') process['exitCode'] = 1;", "which Node defines"],
    ["if (typeof globalThis.fetch === 'function') throw 1;", "which Node defines"],
    ["require.resolve('x');", "which Node defines"],
    ["if (module.paths) throw 1;", "which Node defines"],
    ["export {};\nmodule.exports = 1;", "which Node defines"],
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
    const { unverified } = graphOf({
      "main.js": [
        "module.exports = { fetch: 1 };",
        "exports.a = function () { return this.process; };",
        "if ([].constructor.name !== 'Array') throw new Error('x');",
        "if (1 + 1 !== 2) throw new Error('x');",
      ].join("\n"),
    });
    expect(unverified).toEqual([]);
  });
});

describe("#8549 against Node", () => {
  let measuring: ChildProcess;
  beforeAll(async () => {
    const execArgv = ["--max-old-space-size=6144", "--import", "tsx"];
    measuring = fork(join(REPO_ROOT, "tests/helpers/measure-node-test.ts"), { cwd: REPO_ROOT, execArgv });
    await once(measuring, "message");
  }, 300_000);
  afterAll(() => {
    measuring.kill();
  });

  /** The row of `files["test/<name>"]`, and the exit code Node gives it. */
  async function compare(name: string, files: Record<string, string>) {
    const root = checkout(files);
    measuring.send({ root, name });
    const [{ row, phases }] = (await once(measuring, "message")) as [{ row: Row; phases: string[] }];
    return { row, phases, exitCode: spawnSync(process.execPath, [join(root, "test", name)]).status };
  }

  it.each([
    ["a thenable that throws", "m.mjs", "for await (const x of [{ get then() { throw 1; } }]) {}"],
    ["eval", "e.js", "(0, eval)('Promise.reject(new Error(1))');"],
    ["Function", "f.js", "new Function('Promise.reject(new Error(1))')();"],
    ["a name the module does not export", "l.mjs", "import { nope } from './common/a.mjs';"],
    ["a directory", "d.mjs", "import './common';"],
    ["JSON without attributes", "j.mjs", "import j from './common/d.json';"],
    ["an early error", "s.js", "function f() { let a; var a; }"],
    ["a script in a module", "w.mjs", "with ({}) {}"],
    ["a guard on a name js2 lacks", "g.js", "if (typeof module === 'object') throw 1;"],
    ["module.exports in a package of ES modules", "p.js", "require('./common/esm/x.js');"],
    ["an exit status on a required process", "x.js", "const p = require('process'); p.exitCode = 1;"],
    [
      "members of a required process",
      "v.js",
      "const p = require('node:process'); if (p.version && p.argv && p.pid && p.setUncaughtExceptionCaptureCallback) throw 1;",
    ],
    ["a module beside an ES module", "b.js", "require('./common/a.mjs'); if (require('path').sep) throw 1;"],
    ["a rejection of a Node module", "r.js", "require('events').once(1);"],
  ])("does not pass what Node fails: %s", { timeout: 300_000 }, async (_what, name, source) => {
    const { row, exitCode } = await compare(name, {
      ...LIBRARY,
      [`test/${name}`]: source,
      "test/common/index.js": "",
      "test/common/a.mjs": "export const a = 1;",
      "test/common/d.json": "{}",
      "test/common/esm/package.json": '{ "type": "module" }',
      "test/common/esm/x.js": "module.exports = 1;",
    });
    expect(exitCode).toBe(1);
    expect(row.status).not.toBe("pass");
  });

  it("keeps script semantics and drains timers when a built-in needs entropy", { timeout: 300_000 }, async () => {
    const { row, exitCode } = await compare("entropy.js", {
      ...LIBRARY,
      "lib/crypto.js": "exports.randomFillSync = internalBinding('cryptography/random').fillRandomly;",
      "lib/timers.js": "exports.setImmediate = cb => internalBinding('timers').completer()(cb);",
      "test/entropy.js": `// Flags: --no-warnings
        if ((function () { return this; })() !== globalThis) throw Error('sloppy');
        if ((function () { 'use strict'; return this; })() !== undefined) throw Error('strict');
        const bytes = new Uint8Array(64);
        require('node:crypto').randomFillSync(bytes);
        if (!bytes.some(Boolean)) throw Error('empty');
        require('node:timers').setImmediate(() => { throw Error('reached callback'); });`,
    });
    expect(exitCode).toBe(1);
    expect(row).toMatchObject({ status: "fail", reason: "Error: reached callback" });
  });

  it("passes what Node passes, and names the phases", { timeout: 120_000 }, async () => {
    const { row, phases, exitCode } = await compare("ok.js", {
      "test/ok.js": "const dep = require('./dep');\nif (dep.a !== 1) throw new Error('x');",
      "test/dep.js": "exports.a = 1;",
    });
    expect(exitCode).toBe(0);
    expect(row.status).toBe("pass");
    expect(phases).toEqual(["compile", "run"]);
  });

  it("passes a test of a Node module that starts nothing", { timeout: 300_000 }, async () => {
    const { row, exitCode } = await compare("n.js", {
      ...LIBRARY,
      "test/n.js": "if (require('path').sep !== '/') throw new Error('x');",
    });
    expect(exitCode).toBe(0);
    expect([row.status, row.reason]).toEqual(["pass", undefined]);
  });

  it("says what was thrown", { timeout: 120_000 }, async () => {
    const { row } = await compare("t.js", { "test/t.js": "throw new Error('named');" });
    expect(row).toMatchObject({ status: "fail", reason: "Error: named" });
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

  it("names the refusal and the error", () => {
    expect(verdictOf({ ...observed, refusal: "no plan" })).toEqual({ status: "compile-refusal", reason: "no plan" });
    expect(verdictOf({ ...observed, thrown: "a trap", unverified: ["y"] })).toEqual({
      status: "fail",
      reason: "a trap",
    });
  });

  it("judges a lost child by its phase, and not at all where the runner or an outside signal ended it", () => {
    expect(lostVerdict({ kind: "timeout", phase: "run" }).status).toBe("timeout");
    expect(lostVerdict({ kind: "exited", phase: "compile", signal: "SIGABRT" }).status).toBe("compile-refusal");
    expect(lostVerdict({ kind: "exited", phase: "run" }).status).toBe("fail");
    expect(lostVerdict({ kind: "exited", phase: "compile", signal: "SIGKILL" }).status).toBe("unmeasured");
    expect(lostVerdict({ kind: "exited" }).status).toBe("unmeasured");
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
    const commit = commitAll(root);
    rmSync(join(root, "test/parallel/test-b.js"));
    expect(testFiles(root, commit)).toEqual(["parallel/test-a.mjs", "parallel/test-b.js", "es-module/test-c.cjs"]);
  });

  it("takes a listed file once, and refuses one Node does not have", () => {
    expect(listedFiles("b\na\r\nb\n\n", ["a", "b", "c"])).toEqual(["b", "a"]);
    expect(() => listedFiles("a\nz\n", ["a"])).toThrow("not a Node test: z");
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
      { file: "a", status: "pass" },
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
    const commit = commitAll(root);
    expect(checkoutProblem(root, commit)).toBeUndefined();
    expect(checkoutProblem(root, "0".repeat(40))).toContain("not 0000");
    writeFileSync(join(root, "test.js"), "2;");
    expect(checkoutProblem(root, commit)).toContain("modified");
  });

  /** A repository with what a run reads of Node's, as a pin, and a directory to fetch it to. */
  function pinned() {
    const repo = checkout({
      "lib/a.js": "",
      "deps/minimatch/index.js": "exports.Minimatch = class {};",
      "test/common/index.js": "",
      "test/parallel/test-a.js": "",
      "test/parallel/test-b.js": "",
      "test/es-module/test-c.mjs": "",
      "test/fixtures/x.js": "",
      "test/fixtures/wpt/y.js": "",
    });
    return { pin: { repo, commit: commitAll(repo) }, dir: join(checkout({}), "node") };
  }

  it("refuses a checkout that lacks a needed file, and completes it", () => {
    const { pin, dir } = pinned();
    fetchPinned(dir, pin);
    expect(checkoutProblem(dir, pin.commit)).toBeUndefined();
    expect(new NodeLibrary(dir).file("internal/deps/minimatch/index")?.text).toBe("exports.Minimatch = class {};");
    git(dir, "sparse-checkout", "set", "--no-cone", "/test/common/", "/test/parallel/test-a.js");
    expect(checkoutProblem(dir, pin.commit)).toContain("lacks, or does not track changes of, 5 files");
    fetchPinned(dir, pin);
    expect(checkoutProblem(dir, pin.commit)).toBeUndefined();
  });

  it("sees a change git was told to ignore", () => {
    const { pin, dir } = pinned();
    fetchPinned(dir, pin);
    git(dir, "update-index", "--assume-unchanged", "test/common/index.js");
    writeFileSync(join(dir, "test/common/index.js"), "2;");
    expect(checkoutProblem(dir, pin.commit)).toContain("test/common/index.js");
  });

  it.each(["empty", "initialized"])("recovers from an interrupted fetch (%s .git)", (state) => {
    const { pin, dir } = pinned();
    mkdirSync(join(dir, ".git"), { recursive: true });
    if (state === "initialized") git(dir, "init", "-q");
    expect(checkoutProblem(dir, pin.commit)).toContain("has no commit");
    fetchPinned(dir, pin);
    expect(checkoutProblem(dir, pin.commit)).toBeUndefined();
  });
});

describe("#8549 resumed run", () => {
  it("tells apart trees that differ in measuring code, and only there", () => {
    const root = checkout({ "src/a.ts": "1;", "scripts/b.mts": "1;", "plan/c.md": "1" });
    commitAll(root);
    const seen = [treeIdentity(root)];
    expect(seen[0]!.compilerChanges).toBe("none");
    writeFileSync(join(root, "plan/c.md"), "2");
    expect(treeIdentity(root)).toEqual(seen[0]);
    for (const [name, text] of [
      ["src/a.ts", "2;"],
      ["src/a.ts", "3;"],
      ["scripts/b.mts", "2;"],
      ["src/new.ts", "1;"],
      ["src/new.ts", "2;"],
    ] as const) {
      writeFileSync(join(root, name), text);
      seen.push(treeIdentity(root));
    }
    expect(new Set(seen.map((identity) => JSON.stringify(identity))).size).toBe(6);
  });

  it("refuses rows of another run and rows without an identity", () => {
    const out = join(checkout({}), "deep/out.jsonl");
    claimOutput(out, { compiler: "a", timeoutS: 1 });
    // Without a row nothing is lost by another identity.
    claimOutput(out, { compiler: "a", timeoutS: 2 });
    writeFileSync(out, `${JSON.stringify({ file: "x" })}\n`);
    claimOutput(out, { compiler: "a", timeoutS: 2 });
    expect(() => claimOutput(out, { compiler: "a", timeoutS: 1 })).toThrow("rows of another run");
    rmSync(`${out}.run.json`);
    expect(() => claimOutput(out, { compiler: "a", timeoutS: 2 })).toThrow("nothing says");
  });

  it("measures a cut-off row and a file without a verdict again", () => {
    const row = (file: string, status: string) => `${JSON.stringify({ file, status })}\n`;
    const out = join(checkout({ "out.jsonl": `${row("a", "pass")}${row("b", "threw")}{"file":"c","sta` }), "out.jsonl");
    expect([...retainRows<Row>(out, isMeasured)]).toEqual(["a"]);
    appendFileSync(out, row("c", "fail"));
    expect(readRows(out).map(({ file }) => file)).toEqual(["a", "c"]);
  });

  it.each([
    ["--jobs", "x"],
    ["--sample", "x"],
    ["--sample", "0"],
    ["--timeout-s", "1.5"],
  ])("rejects %s %s", { timeout: 60_000 }, (flag, value) => {
    const run = join(REPO_ROOT, "scripts/node-tests/run.mts");
    const { status, stderr } = spawnSync(process.execPath, ["--import", "tsx", run, "--out", "x", flag, value], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    expect(status).toBe(1);
    expect(stderr).toContain(`${flag} must be a whole number above zero, got "${value}"`);
  });
});

describe("#8549 pool", () => {
  /** Runs `files` through children that run `child`, and returns the rows. */
  async function pool(files: string, child: string[], out: string) {
    const root = checkout({ "files.txt": files, "child.mjs": child.join("\n") });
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
    return readRows<{ file: string; loss?: object }>(out);
  }

  it("replaces the child after each file, records a lost one with its phase, and resumes", async () => {
    const out = join(checkout({ "out.jsonl": `${JSON.stringify({ file: "ok2" })}\n{"fi` }), "out.jsonl");
    const rows = await pool(
      "ok1\ndies\nkilled\nhangs\nok2\n",
      [
        "import { writeSync } from 'node:fs';",
        "import { createInterface } from 'node:readline';",
        "const say = (answer) => writeSync(3, JSON.stringify(answer) + '\\n');",
        "say({ ready: true });",
        "for await (const file of createInterface({ input: process.stdin })) {",
        "  if (file === 'dies') process.exit(1);",
        "  say({ phase: 'compile' });",
        "  if (file === 'killed') process.kill(process.pid, 'SIGABRT');",
        "  else if (file !== 'hangs') say({ file, phase: 'a field of a row', pid: process.pid });",
        "}",
      ],
      out,
    );
    expect(rows.map(({ file }) => file).sort()).toEqual(["dies", "hangs", "killed", "ok1", "ok2"]);
    expect(rows.filter((row) => row.loss)).toEqual([
      { file: "dies", loss: { kind: "exited" } },
      { file: "killed", loss: { kind: "exited", phase: "compile", signal: "SIGABRT" } },
      { file: "hangs", loss: { kind: "timeout", phase: "compile" } },
    ]);
  });

  it("ends the run where a child does not start", async () => {
    const out = join(checkout({}), "out.jsonl");
    await expect(pool("a\nb\n", ["import './gone.mjs';"], out)).rejects.toThrow("did not start");
    expect(readRows(out)).toEqual([]);
  });
});
