// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9322) Speed guard: compiles Octane programs and Acorn with the compiler of the base commit and with the one in the
// working tree, times both builds in turns on this machine, and fails when one of them got much slower or stopped
// running. No stored numbers are involved, so the speed of the machine does not matter.
//
//   pnpm run check:speed [--base <commit>] [--only richards,acorn-linear]
//
// The merge queue compares every entry with the commit it is built on. Accept a loss in the PR's own issue file:
//
//   speed-regression-allow:
//     - richards # <date>: <why>
import { execFile, execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, rmSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { parseArgs, promisify } from "node:util";

import { build } from "esbuild";

import { changeSetAllowances, resolveChangeBase } from "../../scripts/lib/change-scope.mjs";
import { ensureOctaneSources, REPO_ROOT } from "../octane/fetch.mjs";
import { missingSources, selectPrograms } from "./programs.mjs";
import { compare, readTimes, reason, retry } from "./compare.mjs";
import { allowedPrograms, report } from "./verdict.mjs";

const run = promisify(execFile);
const OUT = join(REPO_ROOT, ".tmp", "speed-guard");
const COMPILE_TIMEOUT_MS = 5 * 60 * 1000;
const TIME_TIMEOUT_MS = 2 * 60 * 1000;

const { values } = parseArgs({ options: { base: { type: "string" }, only: { type: "string", multiple: true } } });

async function child(script, args, timeout) {
  const { stdout } = await run(
    process.execPath,
    ["--max-old-space-size=3072", join(import.meta.dirname, script), ...args],
    { timeout },
  );
  return stdout;
}

/** Bundle the compiler of one source tree. The bundle lies beside `src/`, like scripts/compiler-bundle.mjs does. */
async function bundleCompiler(tree, name) {
  const outfile = join(OUT, name, "scripts", "compiler.mjs");
  await build({
    entryPoints: [join(tree, "src/test262/test262-prepared-entry.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    external: ["typescript", "binaryen", "typescript7", "typescript7/*"],
    logLevel: "error",
  });
  return outfile;
}

/** Unpack `src/` of the base commit. */
function baseTree(base) {
  const tree = join(OUT, "base");
  const archive = execFileSync("git", ["archive", base, "src"], { cwd: REPO_ROOT, maxBuffer: 2 ** 30 });
  execFileSync("tar", ["-x", "-C", tree], { input: archive });
  return tree;
}

/** Compile every program with both compilers, one process per core. Returns `compiled(program, tree)`. */
async function compileAll(programs, compilers) {
  const jobs = programs.flatMap((program) => Object.keys(compilers).map((tree) => ({ program, tree })));
  const outcomes = new Map();
  const worker = async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const wasm = join(OUT, job.tree, `${job.program.name}.wasm`);
      const outcome = await retry(() =>
        child("compile.mjs", [compilers[job.tree], job.program.name, wasm], COMPILE_TIMEOUT_MS),
      ).then(
        () => ({ wasm }),
        (error) => ({ error: reason(error) }),
      );
      outcomes.set(wasm, outcome);
    }
  };
  await Promise.all(Array.from({ length: availableParallelism() }, worker));
  return (program, tree) => outcomes.get(join(OUT, tree, `${program.name}.wasm`));
}

/** Retry source retrieval without discarding the benchmarks that were verified. */
async function unavailableSources(programs) {
  if (!programs.some(({ octane }) => octane)) return new Map();
  let missing;
  for (const pause of [0, 5_000, 20_000]) {
    await setTimeout(pause);
    missing = missingSources(programs, await ensureOctaneSources());
    if (!missing.size) break;
  }
  return missing;
}

async function main() {
  const programs = selectPrograms(values.only?.join(","));
  const base = values.base ?? resolveChangeBase(REPO_ROOT).base;
  if (!base) throw new Error("no base commit to compare with, pass --base <commit>");
  const missing = await unavailableSources(programs);
  const available = programs.filter(({ name }) => !missing.has(name));
  const results = [];
  if (available.length) {
    rmSync(OUT, { recursive: true, force: true });
    mkdirSync(join(OUT, "base"), { recursive: true });
    const compiled = await compileAll(available, {
      base: await bundleCompiler(baseTree(base), "base"),
      head: await bundleCompiler(REPO_ROOT, "head"),
    });
    for (const program of available) {
      const time = (...builds) =>
        readTimes(() => child("time.mjs", [program.name, ...builds], TIME_TIMEOUT_MS), builds.length);
      results.push(await compare(program.name, compiled(program, "base"), compiled(program, "head"), time));
    }
  }
  for (const [name, files] of missing) results.push({ name, unavailable: `missing verified sources: ${files}` });

  const allowed = allowedPrograms(changeSetAllowances(REPO_ROOT, base, "speed-regression-allow").keys());
  const { text, unavailable, failed, exitCode } = report(results, allowed, programs);
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  if (unavailable.length)
    console.log(
      `::${exitCode === 2 ? "error" : "warning"}::Speed comparison incomplete for ${unavailable.join(", ")}.`,
    );
  process.exitCode = exitCode;
  if (failed.length === 0) return;
  console.log(
    `::error::Much slower than the base commit, or broken: ${failed.join(", ")}. Reproduce with ` +
      `"pnpm run check:speed --base <commit> --only ${failed.join(",")}". If the loss is intended, list it under ` +
      '"speed-regression-allow:" in the issue file of the PR.',
  );
}

await main();
