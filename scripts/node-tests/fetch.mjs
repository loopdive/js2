// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Node's own tests at the commit `pin.json` names, as a sparse checkout in the gitignored `.node-tests-cache/<commit>`.
 *
 *   node scripts/node-tests/fetch.mjs
 *
 * The commit id is the checksum: git verifies every object against it, and `checkoutProblem` finds a checkout that is
 * at another commit, was modified since or lacks files.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const PIN = JSON.parse(readFileSync(new URL("pin.json", import.meta.url), "utf8"));
export const CHECKOUT = join(REPO_ROOT, ".node-tests-cache", PIN.commit);

/** What a run reads of Node's repository, as git path specs. */
const NEEDED = [
  "lib",
  "deps/minimatch/index.js",
  "src/node_root_certs.h",
  "test/common",
  "test/parallel",
  "test/es-module",
  "test/fixtures",
];
const NOT_NEEDED = ["test/fixtures/wpt"];

/**
 * Runs git in the repository at `cwd`: free of the `GIT_*` variables a hook sets for the js2 repository, and never in
 * a repository above `cwd`, which for a damaged checkout would be js2's.
 */
export function git(cwd, ...args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  return execFileSync("git", args, {
    cwd,
    env: { ...env, GIT_CEILING_DIRECTORIES: dirname(cwd) },
    encoding: "utf8",
    maxBuffer: 2 ** 30,
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
}

/** The commit checked out at `dir`, or undefined where an interrupted fetch left none. */
function headOf(dir) {
  try {
    return git(dir, "rev-parse", "--quiet", "--verify", "HEAD^{commit}");
  } catch {
    return undefined;
  }
}

/** Why the checkout at `dir` is not `commit`, unmodified and with every needed file, or undefined. */
export function checkoutProblem(dir, commit) {
  if (!existsSync(join(dir, ".git"))) return `no checkout at ${dir}`;
  const head = headOf(dir);
  if (!head) return `checkout at ${dir} has no commit`;
  if (head !== commit) return `checkout is at ${head}, not ${commit}`;
  const changes = git(dir, "status", "--porcelain", "--untracked-files=all");
  if (changes) return `checkout is modified:\n${changes}`;
  // `H` is a file in the tree. Git reports no change of any other: one a sparse checkout leaves out, or told to ignore.
  const unchecked = git(dir, "ls-files", "-v", "--", ...NEEDED, ...NOT_NEEDED.map((path) => `:!${path}`))
    .split("\n")
    .filter((line) => line && !line.startsWith("H "));
  if (unchecked.length === 0) return undefined;
  return `checkout lacks, or does not track changes of, ${unchecked.length} files: ${unchecked[0].slice(2)}, …`;
}

/** Fetches `pin.commit` into `dir`; continues whatever an earlier, interrupted or narrower fetch left there. */
export function fetchPinned(dir, pin) {
  mkdirSync(dir, { recursive: true });
  // Node's repository has no package.json at its root; without this one, js2's would make every test an ES module.
  writeFileSync(join(dirname(dir), "package.json"), "{}\n");
  git(dir, "init", "-q");
  git(dir, "config", "remote.origin.url", pin.repo);
  git(dir, "config", "remote.origin.promisor", "true");
  git(dir, "config", "remote.origin.partialclonefilter", "blob:none");
  const paths = [...NEEDED.map((path) => `/${path}`), ...NOT_NEEDED.map((path) => `!/${path}/`)];
  git(dir, "sparse-checkout", "set", "--no-cone", ...paths);
  git(dir, "fetch", "-q", "--depth=1", "--filter=blob:none", "origin", pin.commit);
  git(dir, "checkout", "-q", "--detach", pin.commit);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (checkoutProblem(CHECKOUT, PIN.commit)) fetchPinned(CHECKOUT, PIN);
  const problem = checkoutProblem(CHECKOUT, PIN.commit);
  if (problem) {
    console.error(`node-tests: ${problem}`);
    process.exit(1);
  }
  console.log(`node-tests: ${PIN.release} (${PIN.commit}) at ${CHECKOUT}`);
}
