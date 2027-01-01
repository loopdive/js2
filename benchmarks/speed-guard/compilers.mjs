// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9322) The compiler of the base commit and the one in the working tree, each bundled into one file, and the child
// processes that use them. Shared by the speed guard and the compile time report (#10787).
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

import { build } from "esbuild";

import { resolveChangeBase } from "../../scripts/lib/change-scope.mjs";
import { COMPILER_PATHS } from "../../scripts/lib/workspace-packages.mjs";
import { REPO_ROOT } from "../octane/fetch.mjs";

const run = promisify(execFile);

/** Run a script in a process of its own. Resolves to what it printed. */
export async function child(script, args, { timeout, nodeOptions = [] }) {
  const { stdout } = await run(process.execPath, ["--max-old-space-size=3072", ...nodeOptions, script, ...args], {
    timeout,
  });
  return stdout;
}

/** The commit to compare with: the given one, or where this change-set starts. */
export function requireBase(given) {
  const base = given ?? resolveChangeBase(REPO_ROOT).base;
  if (!base) throw new Error("no base commit to compare with, pass --base <commit>");
  return base;
}

/** Bundle the compiler of one source tree, as the test262 worker takes it. The bundle lies beside `src/`, like scripts/compiler-bundle.mjs does. */
async function bundleCompiler(tree, outfile) {
  await build({
    entryPoints: [join(tree, "src/test262/worker-compiler.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    external: ["typescript", "binaryen", "typescript7", "typescript7/*"],
    logLevel: "error",
  });
  return outfile;
}

/**
 * Unpack the compiler's sources of the base commit into `tree`: `src/` and the packages, which `src/` imports from
 * (#10961). The links that name the packages come with them.
 */
function unpackBase(base, tree) {
  mkdirSync(tree, { recursive: true });
  const archive = execFileSync("git", ["archive", base, ...COMPILER_PATHS], { cwd: REPO_ROOT, maxBuffer: 2 ** 30 });
  execFileSync("tar", ["-x", "-C", tree], { input: archive });
}

/** Empty the directory `out` and put both compilers there. */
export async function bundleCompilers(base, out) {
  rmSync(out, { recursive: true, force: true });
  const baseTree = join(out, "base");
  unpackBase(base, baseTree);
  return {
    base: await bundleCompiler(baseTree, join(baseTree, "scripts", "compiler.mjs")),
    head: await bundleCompiler(REPO_ROOT, join(out, "head", "scripts", "compiler.mjs")),
  };
}
