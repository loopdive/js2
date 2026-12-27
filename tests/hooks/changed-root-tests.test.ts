// #7558 — scripts/hooks/changed-root-tests.sh is the one selector for "the root
// test files this change adds or modifies": pre-push runs it, and so does the
// merge queue's `quality` job, where it is the only gate for forks.
//
// Two properties the queue depends on:
//   * the base is the merge-base with main, not the commit's first parent — in
//     a merge group the PRs ahead of this one are not on main yet, and their own
//     queue runs are cancelled when the group merges first, so a first-parent
//     diff would let their changed tests merge unrun;
//   * every way of failing to compute the selection exits non-zero.
//
// #7669 — the selector also owns the time bound (it grows with the number of
// files) and runs the files CHANGED_ROOT_TESTS_JOBS at a time.
//
// Driven against a throwaway git repo with a stub `pnpm` on PATH.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pinsFor } from "../../scripts/lib/prepared-agreement-pins.mjs";

const REPO_ROOT = resolve(__dirname, "..", "..");
const SELECTOR = join(REPO_ROOT, "scripts", "hooks", "changed-root-tests.sh");
const PINS_LIB = join(REPO_ROOT, "scripts", "lib", "prepared-agreement-pins.mjs");
const FIXTURE_PINS = {
  triggers: ["src/ir/", "src/checker/oracle.ts", "scripts/prepared-agreement-pins.json"],
  files: [
    { path: "tests/pin-a.test.ts", seconds: 1 },
    { path: "tests/pin-b.test.ts", seconds: 1 },
  ],
};

function childEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // Drop hook-context git variables and any inherited selector base.
  for (const k of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_PREFIX",
    "CHANGED_ROOT_TESTS_BASE",
  ])
    delete env[k];
  // One file at a time unless a row asks otherwise: the default depends on the box.
  return { ...env, CHANGED_ROOT_TESTS_JOBS: "1", ...extra };
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "core.hooksPath=/dev/null", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { cwd, encoding: "utf8", env: childEnv() },
  ).trim();
}

function commitFile(repo: string, path: string, message: string): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), `// ${message}\n`);
  git(repo, "add", path);
  git(repo, "commit", "-q", "-m", message);
}

function select(repo: string, args: string[], extra: Record<string, string> = {}) {
  const r = spawnSync("/bin/sh", ["scripts/hooks/changed-root-tests.sh", ...args], {
    cwd: repo,
    encoding: "utf8",
    env: childEnv(extra),
    stdio: ["ignore", "pipe", "pipe"],
  });
  return { status: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
}

describe("#7558 changed-root-tests selector", () => {
  let dir: string;
  let repo: string;
  let bin: string;
  let calls: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "changed-root-7558-"));
    repo = join(dir, "repo");
    bin = join(dir, "bin");
    calls = join(dir, "pnpm-calls");
    mkdirSync(join(repo, "scripts", "hooks"), { recursive: true });
    mkdirSync(bin);
    // The stub runner: a `red` file fails, a `slow` one sleeps, each says so.
    writeFileSync(
      join(bin, "pnpm"),
      `#!/bin/sh
echo "$*" >> "${calls}"
echo "stub log of $4"
case "$4" in
  *red*) exit 1 ;;
  *slow*) sleep "\${SLOW_SECONDS:-0}"; echo "end $4" >> "${calls}" ;;
esac
exit "\${PNPM_RC:-0}"
`,
    );
    chmodSync(join(bin, "pnpm"), 0o755);

    git(repo, "init", "-q", "-b", "main");
    copyFileSync(SELECTOR, join(repo, "scripts", "hooks", "changed-root-tests.sh"));
    mkdirSync(join(repo, "scripts", "lib"));
    copyFileSync(PINS_LIB, join(repo, "scripts", "lib", "prepared-agreement-pins.mjs"));
    writeFileSync(join(repo, "scripts", "prepared-agreement-pins.json"), JSON.stringify(FIXTURE_PINS));
    git(repo, "add", "scripts");
    commitFile(repo, "src/checker/oracle.ts", "a named seam");
    commitFile(repo, "tests/old.test.ts", "main");
    commitFile(repo, "tests/pin-a.test.ts", "a pin");
    commitFile(repo, "tests/pin-b.test.ts", "a pin that a branch also changes");
    git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
    // A merge group of two PRs: neither is on main yet.
    git(repo, "checkout", "-q", "-b", "queue");
    commitFile(repo, "tests/issue-1.test.ts", "first PR in the group");
    commitFile(repo, "tests/issue-2.test.ts", "second PR in the group");
    commitFile(repo, "tests/linear-x.test.ts", "excluded family");
    commitFile(repo, "tests/ir/nested.test.ts", "not a root file");
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("selects everything between main and HEAD, including PRs queued ahead", () => {
    const r = select(repo, ["--list"]);
    expect(r.status).toBe(0);
    expect(r.stdout.trim().split("\n")).toEqual(["tests/issue-1.test.ts", "tests/issue-2.test.ts"]);
  });

  it("a first-parent base would miss the earlier PR (why the default is the merge-base)", () => {
    const r = select(repo, ["--list"], { CHANGED_ROOT_TESTS_BASE: "HEAD~3" });
    expect(r.stdout.trim().split("\n")).toEqual(["tests/issue-2.test.ts"]);
    // (#7669) An overridden base hides files, so it is announced.
    expect(r.stderr).toMatch(/base is HEAD~3; root test files changed before it are NOT run/);
    expect(select(repo, ["--list"]).stderr).toBe("");
  });

  it("fails closed when the main ref cannot be resolved", () => {
    const r = select(repo, ["--list"], { CHANGED_ROOT_TESTS_BASE: "refs/remotes/nowhere/main" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("cannot resolve a merge base");
  });

  it("runs each selected file alone and fails on the first red one", () => {
    writeFileSync(calls, "");
    const path = `${bin}:${process.env.PATH}`;
    expect(select(repo, [], { PATH: path }).status).toBe(0);
    expect(readFileSync(calls, "utf8").trim().split("\n")).toEqual([
      expect.stringMatching(/^exec vitest run tests\/issue-1\.test\.ts /),
      expect.stringMatching(/^exec vitest run tests\/issue-2\.test\.ts /),
    ]);
    writeFileSync(calls, "");
    const red = select(repo, [], { PATH: path, PNPM_RC: "1" });
    expect(red.status).toBe(1);
    expect(readFileSync(calls, "utf8").trim().split("\n")).toHaveLength(1);
  });

  it("selects a renamed file under its new path and keeps a name with spaces whole", () => {
    git(repo, "checkout", "-q", "-b", "rename", "main");
    try {
      git(repo, "mv", "tests/old.test.ts", "tests/renamed.test.ts");
      git(repo, "commit", "-q", "-m", "rename");
      commitFile(repo, "tests/with space.test.ts", "a name with a space");
      expect(select(repo, ["--list"]).stdout.trim().split("\n")).toEqual([
        "tests/renamed.test.ts",
        "tests/with space.test.ts",
      ]);
      writeFileSync(calls, "");
      expect(select(repo, [], { PATH: `${bin}:${process.env.PATH}` }).status).toBe(0);
      expect(readFileSync(calls, "utf8").trim().split("\n")).toEqual([
        expect.stringMatching(/^exec vitest run tests\/renamed\.test\.ts /),
        expect.stringMatching(/^exec vitest run tests\/with space\.test\.ts /),
      ]);
    } finally {
      git(repo, "checkout", "-q", "queue");
    }
  });

  it("--run-list runs exactly the given selection without recomputing it", () => {
    const list = join(dir, "selection.txt");
    writeFileSync(list, "tests/issue-2.test.ts\n");
    writeFileSync(calls, "");
    // An unresolvable base proves no selection is recomputed.
    const r = select(repo, ["--run-list", list], {
      PATH: `${bin}:${process.env.PATH}`,
      CHANGED_ROOT_TESTS_BASE: "refs/remotes/nowhere/main",
    });
    expect(r.status).toBe(0);
    expect(readFileSync(calls, "utf8").trim().split("\n")).toEqual([
      expect.stringMatching(/^exec vitest run tests\/issue-2\.test\.ts /),
    ]);
    expect(select(repo, ["--run-list", join(dir, "missing.txt")]).status).toBe(1);
  });

  // ── #7707: the Prepared-agreement pins ───────────────────────────────────
  const onSrcBranch = (name: string, paths: string[], body: () => void) => {
    git(repo, "checkout", "-q", "-b", name, "queue");
    try {
      for (const path of paths) commitFile(repo, path, path);
      body();
    } finally {
      git(repo, "checkout", "-q", "queue");
    }
  };

  it("(#7707) --list puts the pins before the changed files when src/ir changes, without repeating one", () => {
    onSrcBranch("ir-change", ["src/ir/lower.ts", "tests/pin-b.test.ts"], () => {
      expect(select(repo, ["--list"]).stdout.trim().split("\n")).toEqual([
        "tests/pin-a.test.ts",
        "tests/pin-b.test.ts",
        "tests/issue-1.test.ts",
        "tests/issue-2.test.ts",
      ]);
    });
  });

  it("(#7707) fails the selection of any change when a pinned file is missing", () => {
    onSrcBranch("pin-deleted", [], () => {
      git(repo, "rm", "-q", "tests/pin-a.test.ts");
      git(repo, "commit", "-q", "-m", "delete a pin");
      const r = select(repo, ["--list"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("pinned or trigger file(s) missing: tests/pin-a.test.ts");
    });
  });

  it("(#7707) fails the selection of any change when a file trigger is missing", () => {
    onSrcBranch("trigger-deleted", [], () => {
      git(repo, "rm", "-q", "src/checker/oracle.ts");
      git(repo, "commit", "-q", "-m", "delete a trigger");
      const r = select(repo, ["--list"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("pinned or trigger file(s) missing: src/checker/oracle.ts");
    });
  });

  it("(#7707) a file renamed out of a trigger directory fires the pins", () => {
    onSrcBranch("rename-out", ["src/ir/moved.ts"], () => {
      git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
      git(repo, "mv", "src/ir/moved.ts", "src/elsewhere.ts");
      git(repo, "commit", "-q", "-m", "rename out of src/ir");
      try {
        expect(select(repo, ["--list"]).stdout.trim().split("\n")).toEqual([
          "tests/pin-a.test.ts",
          "tests/pin-b.test.ts",
        ]);
      } finally {
        git(repo, "update-ref", "refs/remotes/origin/main", "main");
      }
    });
  });

  it("(#7707) the pin CLI runs through a symlinked path", () => {
    const link = join(dir, "pins-link.mjs");
    symlinkSync(join(repo, "scripts", "lib", "prepared-agreement-pins.mjs"), link);
    const r = spawnSync(process.execPath, [link, "--all"], { cwd: repo, encoding: "utf8", env: childEnv() });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("tests/pin-a.test.ts\ntests/pin-b.test.ts\n");
  });

  it("(#7707) the per-shard cap counts changed files only: 60 changed files and the pins all run", () => {
    const mass = Array.from({ length: 58 }, (_, i) => `tests/mass-${String(i).padStart(2, "0")}.test.ts`);
    onSrcBranch("mass-ir", ["src/ir/x.ts", ...mass], () => {
      const list = select(repo, ["--list"]).stdout.trim().split("\n");
      const changedFiles = ["tests/issue-1.test.ts", "tests/issue-2.test.ts", ...mass];
      expect(list).toEqual(["tests/pin-a.test.ts", "tests/pin-b.test.ts", ...changedFiles]);
      // ci.yml deals the list round-robin over three shards: shards 1 and 2 each get a pin and 20 changed files
      // (21 lines), which the cap used to cut to 20.
      const ranAll: string[] = [];
      for (const shard of [1, 2, 3]) {
        const part = list.filter((_, i) => i % 3 === shard - 1);
        const file = join(dir, `mass-shard-${shard}.txt`);
        writeFileSync(file, `${part.join("\n")}\n`);
        writeFileSync(calls, "");
        const r = select(repo, ["--run-list", file], { PATH: `${bin}:${process.env.PATH}` });
        expect(r.status).toBe(0);
        expect(r.stdout).not.toContain("NOT RUN");
        ranAll.push(...ran());
      }
      expect(ranAll.sort()).toEqual(list.map((p) => p.replace(/^tests\/(.*)\.test\.ts$/, "$1")).sort());
    });
  });

  it("(#7707) past the cap the pins still run and only changed files beyond the first 20 are named NOT RUN", () => {
    const changedFiles = Array.from({ length: 22 }, (_, i) => `tests/cap-${String(i).padStart(2, "0")}.test.ts`);
    const file = join(dir, "capped.txt");
    writeFileSync(file, `${["tests/pin-a.test.ts", ...changedFiles, "tests/pin-b.test.ts"].join("\n")}\n`);
    writeFileSync(calls, "");
    const r = select(repo, ["--run-list", file], { PATH: `${bin}:${process.env.PATH}` });
    expect(r.status).toBe(0);
    expect(ran()).toEqual(["pin-a", ...changedFiles.slice(0, 20).map((p) => p.slice(6, -8)), "pin-b"]);
    expect(r.stdout).toMatch(
      /NOT RUN \(2 file\(s\) beyond the first 20\):\n {2}tests\/cap-20\.test\.ts\n {2}tests\/cap-21\.test\.ts\n/,
    );
  });

  it("(#7707) a named seam triggers the pins; other src paths and the pre-push run do not", () => {
    onSrcBranch("seam-change", ["src/checker/oracle.ts"], () => {
      expect(select(repo, ["--list"]).stdout).toContain("tests/pin-a.test.ts");
      // The pre-push run (no flag) runs the changed root test files alone, never the pins.
      writeFileSync(calls, "");
      expect(select(repo, [], { PATH: `${bin}:${process.env.PATH}` }).status).toBe(0);
      expect(ran()).toEqual(["issue-1", "issue-2"]);
    });
    onSrcBranch("other-change", ["src/codegen/other.ts", "src/irx/near-miss.ts"], () => {
      expect(select(repo, ["--list"]).stdout).not.toContain("tests/pin-a.test.ts");
    });
  });

  it("(#7707) fails closed when the pin manifest cannot be read", () => {
    const manifest = join(repo, "scripts", "prepared-agreement-pins.json");
    rmSync(manifest);
    try {
      const r = select(repo, ["--list"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("cannot read the pins in scripts/prepared-agreement-pins.json");
    } finally {
      git(repo, "checkout", "--", "scripts/prepared-agreement-pins.json");
    }
  });

  it("prints nothing and exits 0 when no root test changed", () => {
    const r = select(repo, ["--list"], { CHANGED_ROOT_TESTS_BASE: "HEAD" });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
  });
  // ── #7669: the bound and the pool ────────────────────────────────────────
  const onBranch = (name: string, files: string[], body: () => void) => {
    git(repo, "checkout", "-q", "-b", name, "main");
    try {
      for (const f of files) commitFile(repo, `tests/${f}.test.ts`, f);
      body();
    } finally {
      git(repo, "checkout", "-q", "queue");
    }
  };
  const ran = () =>
    readFileSync(calls, "utf8")
      .trim()
      .split("\n")
      .map((l) => l.replace(/^exec vitest run tests\/(\S+)\.test\.ts .*$/, "$1"));
  // A `timeout` that records the bound it was given (after its `-k <grace>`
  // option), then either runs the command unbounded or under the real tool with
  // a bound short enough to test.
  const withTimeoutStub = (): { path: string; bounds: () => number[] } => {
    const stubBin = mkdtempSync(join(dir, "timeout-"));
    const log = join(stubBin, "bounds");
    const real = execFileSync("/bin/sh", ["-c", "command -v timeout || command -v gtimeout"], {
      encoding: "utf8",
    }).trim();
    writeFileSync(
      join(stubBin, "timeout"),
      `#!/bin/sh\nif [ "$1" = "-k" ]; then grace="$2"; shift 2; fi\necho "$1" >> "${log}"\nshift\nif [ -n "\${STUB_BOUND:-}" ]; then exec "${real}" \${grace:+-k "$grace"} "$STUB_BOUND" "$@"; fi\nexec "$@"\n`,
    );
    chmodSync(join(stubBin, "timeout"), 0o755);
    writeFileSync(log, "");
    return {
      path: `${stubBin}:${bin}:${process.env.PATH}`,
      bounds: () => readFileSync(log, "utf8").trim().split("\n").map(Number),
    };
  };

  it("(#7669) the bound grows with the number of files and never drops below 20 minutes", () => {
    const stub = withTimeoutStub();
    const names = (n: number) => Array.from({ length: n }, (_, i) => `f${i}`);
    for (const n of [1, 4, 8])
      onBranch(`bound-${n}`, names(n), () => expect(select(repo, [], { PATH: stub.path }).status).toBe(0));
    const [one, four, eight] = stub.bounds();
    expect(one).toBeGreaterThanOrEqual(1200);
    expect(four).toBeGreaterThan(one);
    expect(eight).toBe(2 * four);
  });

  it("(#7669) a failing file blocks, prints its log first and names what was not reached", () => {
    onBranch("one-red", ["a-ok", "b-red", "c-ok"], () => {
      writeFileSync(calls, "");
      const r = select(repo, [], { PATH: `${bin}:${process.env.PATH}` });
      expect(r.status).toBe(1);
      expect(ran()).toEqual(["a-ok", "b-red"]);
      expect(r.stdout).toMatch(/FAILED \(1 file\(s\)\):\n {2}tests\/b-red\.test\.ts\n/);
      expect(r.stdout).toMatch(/NOT RUN \(not reached\) \(1 file\(s\)\):\n {2}tests\/c-ok\.test\.ts\n/);
      const failedLog = r.stdout.indexOf("---- failed: tests/b-red.test.ts ----\nstub log of tests/b-red.test.ts");
      const passedLog = r.stdout.indexOf("---- passed: tests/a-ok.test.ts ----\nstub log of tests/a-ok.test.ts");
      expect(failedLog).toBeGreaterThan(-1);
      expect(passedLog).toBeGreaterThan(failedLog);
    });
  });

  it("(#7669) two at a time: a failure lets the running file finish and starts no new one", () => {
    onBranch("pool", ["a-slow", "b-red", "c-ok", "d-ok"], () => {
      writeFileSync(calls, "");
      const r = select(repo, [], {
        PATH: `${bin}:${process.env.PATH}`,
        CHANGED_ROOT_TESTS_JOBS: "2",
        SLOW_SECONDS: "3",
      });
      expect(r.status).toBe(1);
      // b-red started while a-slow was still running, and a-slow ran to its end.
      expect(ran().slice(0, 2).sort()).toEqual(["a-slow", "b-red"]);
      expect(ran().slice(2)).toEqual(["end tests/a-slow.test.ts"]);
      expect(r.stdout).toMatch(
        /NOT RUN \(not reached\) \(2 file\(s\)\):\n {2}tests\/c-ok\.test\.ts\n {2}tests\/d-ok\.test\.ts\n/,
      );
      expect(r.stdout).toContain("---- passed: tests/a-slow.test.ts ----");
    });
  });

  it("(#7669) running out of time fails, kills the running file and says what to do", () => {
    const stub = withTimeoutStub();
    onBranch("too-slow", ["a-ok", "b-slow", "c-ok"], () => {
      writeFileSync(calls, "");
      const r = select(repo, [], { PATH: stub.path, STUB_BOUND: "2", SLOW_SECONDS: "4" });
      expect(r.status).toBe(1);
      expect(ran()).toEqual(["a-ok", "b-slow"]);
      expect(r.stdout).toContain(`TIMED OUT after ${stub.bounds()[0]} s (3 file(s) x `);
      expect(r.stdout).toMatch(/CUT OFF while running \(1 file\(s\)\):\n {2}tests\/b-slow\.test\.ts\n/);
      expect(r.stdout).toMatch(/NOT RUN \(not reached\) \(1 file\(s\)\):\n {2}tests\/c-ok\.test\.ts\n/);
      expect(r.stdout).toContain("raise CHANGED_ROOT_TESTS_JOBS (now 1)");
      expect(r.stdout + r.stderr).not.toMatch(/no-verify|CHANGED_ROOT_TESTS_BASE/);
      // Killed, not left running: b-slow never reaches its end.
      execFileSync("sleep", ["3"]);
      expect(ran()).toEqual(["a-ok", "b-slow"]);
    });
  });

  it("(#7669) an interrupt stops the running file instead of leaving it behind", async () => {
    git(repo, "checkout", "-q", "-b", "interrupted", "main");
    try {
      commitFile(repo, "tests/a-slow.test.ts", "a-slow");
      writeFileSync(calls, "");
      const child = spawn("/bin/sh", ["scripts/hooks/changed-root-tests.sh"], {
        cwd: repo,
        env: childEnv({ PATH: `${bin}:${process.env.PATH}`, SLOW_SECONDS: "3" }),
        stdio: "ignore",
      });
      const exited = new Promise<number | null>((done) => child.on("exit", done));
      await new Promise((r) => setTimeout(r, 1000));
      child.kill("SIGTERM");
      expect(await exited).toBe(130);
      await new Promise((r) => setTimeout(r, 3000));
      expect(ran()).toEqual(["a-slow"]);
    } finally {
      git(repo, "checkout", "-q", "queue");
    }
  });

  it("(#7669) refuses to run unbounded without `timeout`; --run-list leaves the bound to its caller", () => {
    // A PATH with what the script needs and no bounding tool.
    const bare = mkdtempSync(join(dir, "bare-"));
    for (const tool of [
      "git",
      "sh",
      "sed",
      "grep",
      "tr",
      "wc",
      "cat",
      "awk",
      "mktemp",
      "rm",
      "getconf",
      "xargs",
      "date",
    ])
      symlinkSync(execFileSync("/bin/sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim(), join(bare, tool));
    const path = `${bin}:${bare}`;
    writeFileSync(calls, "");
    const r = select(repo, [], { PATH: path });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("no `timeout` or `gtimeout` on PATH");
    expect(readFileSync(calls, "utf8")).toBe("");
    const list = join(dir, "unbounded.txt");
    writeFileSync(list, "tests/issue-1.test.ts\n");
    expect(select(repo, ["--run-list", list], { PATH: path }).status).toBe(0);
    expect(ran()).toEqual(["issue-1"]);
  });

  it("(#7669) rejects a job count that is not a positive integer", () => {
    writeFileSync(calls, "");
    const r = select(repo, [], { PATH: `${bin}:${process.env.PATH}`, CHANGED_ROOT_TESTS_JOBS: "0" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("CHANGED_ROOT_TESTS_JOBS must be a positive integer");
    expect(readFileSync(calls, "utf8")).toBe("");
  });

  it("(#9959) selects only the public smoke test on API-only changes", () => {
    const smoke = "tests/public-ir-smoke.test.ts";
    for (const path of ["src/index.ts", "src/ir-option/options.ts", "src/value-bridge-handles.ts", "src/cli.ts"])
      expect(pinsFor([path]), path).toEqual([smoke]);
    expect(pinsFor(["src/runtime/value-bridge.ts", "src/ir-option/default-path.ts"])).toEqual([smoke]);
    expect(pinsFor(["src/ir/lower.ts"])).not.toContain(smoke);
    expect(pinsFor(["src/ir-option-other/options.ts"])).toEqual([]);
  });

  it("(#7707) the real pin manifest names existing root test files within the per-shard budget", () => {
    const manifest = JSON.parse(readFileSync(join(REPO_ROOT, "scripts", "prepared-agreement-pins.json"), "utf8"));
    for (const seam of ["src/ir/", "src/codegen/registry/imports.ts", "src/checker/oracle.ts"])
      expect(manifest.triggers).toContain(seam);
    expect(manifest.triggers).toContain("scripts/prepared-agreement-pins.json");
    const paths = manifest.files.map((pin: { path: string }) => pin.path);
    expect(paths.length).toBeGreaterThan(0);
    expect(new Set(paths).size).toBe(paths.length);
    for (const path of paths) {
      expect(path).toMatch(/^tests\/[^/]+\.test\.ts$/);
      expect(existsSync(join(REPO_ROOT, path)), path).toBe(true);
    }
    // (#7707) Every tests/ helper a pin imports, directly or through another helper, is a trigger.
    const helpers = new Set<string>();
    const queue = [...paths];
    while (queue.length) {
      const from = queue.pop()!;
      for (const [, spec] of readFileSync(join(REPO_ROOT, from), "utf8").matchAll(/from "(\.[^"]+)"/g)) {
        const target = join(dirname(from), spec).replace(/\.js$/, ".ts");
        if (target.startsWith("tests/") && !helpers.has(target)) {
          helpers.add(target);
          queue.push(target);
        }
      }
    }
    expect(helpers.size).toBeGreaterThan(0);
    for (const helper of helpers) expect(manifest.triggers, helper).toContain(helper);
    // About 6 minutes per shard of the queue's three root-tests shards (owner decision, 2026-12-16).
    const seconds = manifest.files.reduce((sum: number, pin: { seconds: number }) => sum + pin.seconds, 0);
    expect(seconds).toBeLessThanOrEqual(3 * 6 * 60);
  });
});
