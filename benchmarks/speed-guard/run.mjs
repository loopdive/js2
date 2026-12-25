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
import { appendFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { parseArgs, promisify } from "node:util";

import { build } from "esbuild";

import { changeSetAllowances, resolveChangeBase } from "../../scripts/lib/change-scope.mjs";
import { ensureOctaneSources, REPO_ROOT } from "../octane/fetch.mjs";
import { PROGRAMS } from "./programs.mjs";
import { allowedPrograms, judge, measureRounds, report } from "./verdict.mjs";

const run = promisify(execFile);
const OUT = join(REPO_ROOT, ".tmp", "speed-guard");
const COMPILE_TIMEOUT_MS = 5 * 60 * 1000;
const TIME_TIMEOUT_MS = 2 * 60 * 1000;

const { values } = parseArgs({ options: { base: { type: "string" }, only: { type: "string" } } });

/** Run a script of this folder and return its output. One repeat, so that a killed process blames no PR. */
async function child(script, args, timeout) {
  const start = () =>
    run(process.execPath, ["--max-old-space-size=3072", join(import.meta.dirname, script), ...args], { timeout });
  const { stdout } = await start().catch(start);
  return stdout;
}

/** The line of a failed child that names the error. */
function reason(error) {
  if (error.killed) return "time limit";
  return /^\S*(?:Error|Exception)\b.*/m.exec(error.stderr ?? "")?.[0] ?? String(error.message).split("\n")[0];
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
      const outcome = await child(
        "compile.mjs",
        [compilers[job.tree], job.program.name, wasm],
        COMPILE_TIMEOUT_MS,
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

const time = async (program, ...builds) =>
  JSON.parse(await child("time.mjs", [program.name, ...builds], TIME_TIMEOUT_MS));

async function compare(program, base, head) {
  const { name } = program;
  if (base.error) return { name, note: `not compared, the base does not compile it: ${base.error}` };
  if (head.error) return { name, broken: head.error };
  if (readFileSync(base.wasm).equals(readFileSync(head.wasm))) return { name, note: "same code" };
  try {
    // Every other round loads the new build first.
    const rounds = await measureRounds(async (round) =>
      round % 2 ? (await time(program, head.wasm, base.wasm)).reverse() : time(program, base.wasm, head.wasm),
    );
    return { name, rounds };
  } catch (error) {
    const baseRuns = await time(program, base.wasm).then(
      () => true,
      () => false,
    );
    return baseRuns ? { name, broken: reason(error) } : { name, note: "not compared, it does not run on the base" };
  }
}

/** What CI's cache lacks is downloaded. Without the sources Acorn alone is measured: GitHub's trouble is not the PR's. */
async function octaneAvailable() {
  for (const pause of [0, 5_000, 20_000]) {
    await setTimeout(pause);
    if ((await ensureOctaneSources()).bad.length === 0) return true;
  }
  console.log("::warning::The Octane sources could not be downloaded, only Acorn is measured.");
  return false;
}

async function main() {
  const base = values.base ?? resolveChangeBase(REPO_ROOT).base;
  if (!base) throw new Error("no base commit to compare with, pass --base <commit>");
  const only = values.only?.split(",");
  let programs = PROGRAMS.filter(({ name }) => !only || only.includes(name));
  if (programs.some(({ octane }) => octane) && !(await octaneAvailable())) programs = programs.filter((p) => !p.octane);

  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(join(OUT, "base"), { recursive: true });
  const compiled = await compileAll(programs, {
    base: await bundleCompiler(baseTree(base), "base"),
    head: await bundleCompiler(REPO_ROOT, "head"),
  });
  const results = [];
  for (const program of programs)
    results.push(await compare(program, compiled(program, "base"), compiled(program, "head")));

  const allowed = allowedPrograms(changeSetAllowances(REPO_ROOT, base, "speed-regression-allow").keys());
  const table = report(results, allowed);
  console.log(table);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n`);
  const failed = results.filter((result) => judge(result, allowed) === "failed").map(({ name }) => name);
  if (failed.length === 0) return;
  console.log(
    `::error::Much slower than the base commit, or broken: ${failed.join(", ")}. Reproduce with ` +
      `"pnpm run check:speed --base <commit> --only ${failed.join(",")}". If the loss is intended, list it under ` +
      '"speed-regression-allow:" in the issue file of the PR.',
  );
  process.exitCode = 1;
}

await main();
