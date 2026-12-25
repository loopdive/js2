// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #9171 — the website's benchmark charts stood still from 2026-11-13: `performance.now()` was the constant 0 in WASI
// programs, and a finished measurement was thrown away whenever main had advanced while it ran.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { workflowStep, workflowStepScript } from "./helpers/workflow-step.js";

describe("#9171 performance.now() in a WASI program", () => {
  it("reads the monotonic clock", async () => {
    const source = `export function elapsed(): number { const t = performance.now(); return performance.now() - t; }`;
    const result = await compile(source, { target: "wasi", optimize: 3 });
    expect(result.success, result.errors.map((e) => e.message).join("\n")).toBe(true);

    let nanoseconds = 5_000_000_000n;
    const clockIds: number[] = [];
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {
      wasi_snapshot_preview1: {
        clock_time_get: (clockId: number, _precision: bigint, out: number) => {
          clockIds.push(clockId);
          new DataView((instance.exports.memory as WebAssembly.Memory).buffer).setBigUint64(out, nanoseconds, true);
          nanoseconds += 2_000_000n;
          return 0;
        },
      },
    });
    expect((instance.exports.elapsed as () => number)()).toBeCloseTo(2, 6);
    expect(clockIds).toEqual([1, 1]);
  });
});

describe("#9171 promotion of a finished measurement", () => {
  const RESULTS = "benchmarks/results";
  const MANIFEST = `${RESULTS}/benchmark-manifest.json`;
  const workflow = readFileSync(resolve(import.meta.dirname, "../.github/workflows/benchmark-refresh.yml"), "utf8");
  const script = workflowStepScript(workflowStep(workflow, "Atomically promote the complete benchmark set"));

  let root: string;
  let env: NodeJS.ProcessEnv;
  let sourceSha: string;

  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  const write = (base: string, path: string, text: string) => {
    mkdirSync(resolve(base, path, ".."), { recursive: true });
    writeFileSync(join(base, path), text);
  };
  const commitToMain = (path: string, text: string) => {
    write(join(root, "dev"), path, text);
    git(join(root, "dev"), "add", "-A");
    git(join(root, "dev"), "commit", "-qm", path);
    git(join(root, "dev"), "push", "-q", "origin", "HEAD:main");
  };
  const onMain = (path: string) => git(join(root, "origin.git"), "show", `main:${path}`);
  const promote = () =>
    spawnSync("bash", ["-e", "-c", script], { cwd: join(root, "workspace"), env, encoding: "utf8" });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "issue-9171-"));
    const bin = join(root, "bin");
    for (const tool of ["ssh-agent", "ssh-add", "ssh-keyscan", "gh"]) {
      write(bin, tool, `#!/bin/sh\n[ "${tool}" = gh ] && echo "$@" >> "${root}/gh-calls"\nexit 0\n`);
      chmodSync(join(bin, tool), 0o755);
    }
    // The step pushes to git@github.com:<repo>.git; send that to a bare repository here.
    write(
      root,
      "gitconfig",
      `[user]\n name = t\n email = t@example.com\n[init]\n defaultBranch = main\n` +
        `[url "file://${root}/origin.git"]\n insteadOf = git@github.com:loopdive/js2.git\n`,
    );
    env = {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: root,
      GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
      GIT_CONFIG_NOSYSTEM: "1",
      GITHUB_REPOSITORY: "loopdive/js2",
      GITHUB_WORKSPACE: join(root, "workspace"),
      MAIN_DEPLOY_KEY: "key",
    };
    mkdirSync(join(root, "workspace"));
    git(root, "init", "-q", "--bare", "origin.git");
    git(root, "clone", "-q", `file://${root}/origin.git`, "dev");
    write(join(root, "dev"), `${RESULTS}/history.json`, "old");
    write(join(root, "dev"), `${RESULTS}/loadtime/gone.wasm`, "old");
    commitToMain(MANIFEST, "old");
    sourceSha = git(join(root, "dev"), "rev-parse", "HEAD");
    env.SOURCE_SHA = sourceSha;
    git(join(root, "workspace"), "clone", "-q", "--depth=1", `file://${root}/origin.git`, "promote");

    const snapshot = join(root, "workspace/downloaded/candidate-snapshot");
    write(snapshot, MANIFEST, "new");
    write(snapshot, `${RESULTS}/history.json`, "new");
    write(snapshot, `${RESULTS}/loadtime/fresh.wasm`, "new");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("lands on top of a main that advanced during the measurement", () => {
    commitToMain("src/other.ts", "merged meanwhile");
    const run = promote();
    expect(run.status, run.stderr).toBe(0);
    expect(onMain(MANIFEST)).toBe("new");
    expect(onMain(`${RESULTS}/history.json`)).toBe("new");
    expect(onMain("src/other.ts")).toBe("merged meanwhile");
    expect(git(join(root, "origin.git"), "ls-tree", "--name-only", "main", `${RESULTS}/loadtime/`)).toBe(
      `${RESULTS}/loadtime/fresh.wasm`,
    );
    expect(readFileSync(join(root, "gh-calls"), "utf8")).toContain("workflow run deploy-pages.yml --ref main");
  });

  it("replays when main advances between its fetch and its push", () => {
    // The first push loses the race: the hook lands another commit on main and refuses.
    const hook = join(root, "origin.git/hooks/pre-receive");
    cpSync(join(root, "dev"), join(root, "racer"), { recursive: true });
    write(join(root, "racer"), "src/race.ts", "raced");
    git(join(root, "racer"), "add", "-A");
    git(join(root, "racer"), "commit", "-qm", "race");
    writeFileSync(
      hook,
      `#!/bin/sh\nrm "$0"\nunset $(env | sed -n 's/^\\(GIT_QUARANTINE[^=]*\\|GIT_[A-Z_]*OBJECT[^=]*\\)=.*/\\1/p')\n` +
        `git fetch -q "${root}/racer" HEAD && git update-ref refs/heads/main FETCH_HEAD\nexit 1\n`,
      { mode: 0o755 },
    );
    const run = promote();
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("Push attempt 1 failed");
    expect(onMain("src/race.ts")).toBe("raced");
    expect(onMain(MANIFEST)).toBe("new");
  });

  it("fails instead of overwriting artifacts that someone else published", () => {
    commitToMain(MANIFEST, "published by another run");
    const run = promote();
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("not overwriting them");
    expect(onMain(MANIFEST)).toBe("published by another run");
  });
});
