// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the rows of an output file belong to, so that a resumed run adds only rows measured the same way. */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { readRows } from "../../ir-census/pool.mts";
import { COMPILER_PATHS } from "../../lib/workspace-packages.mjs";
import { git } from "./fetch.mjs";

/** The paths of the js2 repository a measurement loads code from. */
const MEASURING = [...COMPILER_PATHS, "scripts", "tests", "package.json", "pnpm-lock.yaml", "tsconfig.json"];

/** The commit of the repository at `root`, and a hash of what its tree changes in `MEASURING`, new files included. */
export function treeIdentity(root: string): { compiler: string; compilerChanges: string } {
  const changes = git(root, "diff", "--binary", "--no-ext-diff", "--no-textconv", "HEAD", "--", ...MEASURING);
  const added = git(root, "ls-files", "--others", "--exclude-standard", "-z", "--", ...MEASURING)
    .split("\0")
    .filter(Boolean);
  const hash = createHash("sha256").update(changes);
  for (const path of added) hash.update(`\0${path}\0`).update(readFileSync(join(root, path)));
  return {
    compiler: git(root, "rev-parse", "HEAD"),
    compilerChanges: changes || added.length > 0 ? hash.digest("hex") : "none",
  };
}

/** Records `identity` as what the rows of `out` belong to, or throws when it has rows of another run. */
export function claimOutput(out: string, identity: object): void {
  const path = `${out}.run.json`;
  if (readRows(out).length > 0) {
    if (!existsSync(path)) throw new Error(`${out} has rows but no ${path}: nothing says what they were measured with`);
    const { started: _started, ...previous } = JSON.parse(readFileSync(path, "utf8"));
    if (JSON.stringify(previous) !== JSON.stringify(identity))
      throw new Error(`${out} has rows of another run: ${JSON.stringify(previous)}, not ${JSON.stringify(identity)}`);
    return;
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ ...identity, started: new Date().toISOString() }, null, 2)}\n`);
}
