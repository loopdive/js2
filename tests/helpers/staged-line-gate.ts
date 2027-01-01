// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A scratch repository under the OS tmp dir with its own copy of the line gate, for a test that judges a change-set
 * of its own. The gate finds its repository from where its script lies, so it has to be copied.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const GATE = "scripts/check-loc-budget.mjs";
const GATE_FILES = [
  GATE,
  "scripts/check-func-budget.mjs",
  "scripts/weekly-layer-limits.json",
  "scripts/lib/weekly-limits.mjs",
  "scripts/lib/change-scope.mjs",
  "scripts/lib/layer-budget.mjs",
  "scripts/lib/line-counts.mjs",
  "scripts/lib/sources.mjs",
  "scripts/lib/workspace-packages.mjs",
];
/** A hook exports GIT_DIR and its siblings, which name the real repository: no git or gate here may inherit them. */
const CLEAN_ENV = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));

export function stageLineGate() {
  const cwd = mkdtempSync(join(tmpdir(), "line-gate-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: CLEAN_ENV }).trim();
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), text);
  };
  for (const file of GATE_FILES) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    copyFileSync(join(REPO_ROOT, file), join(cwd, file));
  }
  // The gate imports `typescript`, which Node resolves from the copy's own location.
  symlinkSync(join(REPO_ROOT, "node_modules"), join(cwd, "node_modules"), "junction");
  git("init", "-q");
  return {
    cwd,
    git,
    /** Write a file of the repository, with the folders above it. */
    write,
    /** The tree of the given files as they are now: the base of the change-set that follows. */
    baseOf(...paths: string[]) {
      git("add", "--", ...paths);
      return git("write-tree");
    },
    /** Run the gate on the working tree against `base`. */
    gate: (base: string, command: string[] = [GATE]) =>
      spawnSync(process.execPath, command, { cwd, env: { ...CLEAN_ENV, LOC_GATE_BASE: base }, encoding: "utf8" }),
    dispose: () => rmSync(cwd, { recursive: true, force: true }),
  };
}
