// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Node's own tests at the commit `pin.json` names, as a sparse checkout in the gitignored `.node-tests-cache/<commit>`.
 *
 *   node scripts/node-tests/fetch.mjs
 *
 * The commit id is the checksum: git verifies every object against it, and `checkoutProblem` finds a checkout that is
 * at another commit or was modified since.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const PIN = JSON.parse(readFileSync(new URL("pin.json", import.meta.url), "utf8"));
export const CHECKOUT = join(REPO_ROOT, ".node-tests-cache", PIN.commit);

/** Runs git in `cwd`, free of the `GIT_*` variables a hook sets for the js2 repository. */
export function git(cwd, ...args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  return execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
}

/** Why the checkout at `dir` is not `commit` unmodified, or undefined. */
export function checkoutProblem(dir, commit) {
  if (!existsSync(join(dir, ".git"))) return `no checkout at ${dir}`;
  const head = git(dir, "rev-parse", "HEAD");
  if (head !== commit) return `checkout is at ${head}, not ${commit}`;
  const changes = git(dir, "status", "--porcelain");
  return changes ? `checkout is modified:\n${changes}` : undefined;
}

function fetchPinned() {
  mkdirSync(CHECKOUT, { recursive: true });
  if (!existsSync(join(CHECKOUT, ".git"))) {
    git(CHECKOUT, "init", "-q");
    git(CHECKOUT, "remote", "add", "origin", PIN.repo);
    git(CHECKOUT, "config", "remote.origin.promisor", "true");
    git(CHECKOUT, "config", "remote.origin.partialclonefilter", "blob:none");
  }
  git(CHECKOUT, "sparse-checkout", "set", "--no-cone", ...PIN.paths);
  git(CHECKOUT, "fetch", "-q", "--depth=1", "--filter=blob:none", "origin", PIN.commit);
  git(CHECKOUT, "checkout", "-q", "--detach", PIN.commit);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (checkoutProblem(CHECKOUT, PIN.commit)) fetchPinned();
  const problem = checkoutProblem(CHECKOUT, PIN.commit);
  if (problem) {
    console.error(`node-tests: ${problem}`);
    process.exit(1);
  }
  console.log(`node-tests: ${PIN.release} (${PIN.commit}) at ${CHECKOUT}`);
}
