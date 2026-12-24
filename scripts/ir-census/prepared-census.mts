// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Prepared-path census: where each positive ES5 file stops on the Prepared
 * whole-program path (`TEST262_COMPILER_PATH=ir`, front door
 * `wholeProgram: { kind: "prepared-program-required", version: 1 }`).
 *
 *   npx tsx scripts/ir-census/prepared-census.mts --files .tmp/ir-census/es5-files.txt \
 *     --out .tmp/ir-census/prepared-real.jsonl --harness real|stand-in [--jobs N] [--tree <dir>]
 *
 * - `--harness real`: the literal runner assembly
 *   (`assembleOriginalHarness(...).primary`), the program CI measures.
 * - `--harness stand-in`: the same body behind stand-in-harness.mjs, to
 *   measure what stands behind the prelude.
 * - Compile through `src/test262/test262-prepared-entry.ts` with the options
 *   the CI worker passes (standalone). A refusal is the path's first
 *   gap: its code, stage, detail and line, and the part of the program the line
 *   falls in (`harness:<file>`, `stand-in`, `test`). A thrown compile is
 *   `crash`.
 * - A compiled file is run: instantiate, then `__module_init`. Returning is
 *   `pass`, throwing `fail`. (#8071) An async file is then drained and read as
 *   the worker reads it (`drainAndCaptureNativeStdout`, `asyncRowVerdict`): it
 *   passes where its native stdout holds the completion marker.
 * - Every row of a compiled file lists the refusals of all its abort bodies (#7354 U, `requiredPreparedAbortBodies`:
 *   `aborts`), so a file's other blockers are visible before they trap.
 * - Negative tests are skipped: a compile failure is their expected outcome,
 *   so they say nothing about the path.
 * - `--tree <dir>` measures another checkout, as in census.mts.
 */
import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { discoverFixtureGraph, hasPinnedNamespaceSelfModuleImport } from "../test262-fixture-graph.mjs";
import { preparedJobOptions } from "../test262-prepared-request.mjs";
import { drainAndCaptureNativeStdout } from "../test262-native-drain.mjs";
import { asyncRowVerdict } from "../test262-runtime-verdict.mjs";
import { childLoop, errorText, runPool } from "./pool.mts";
import { refusalOf, trapOf } from "./prepared-outcome.mts";
import {
  type Assembly,
  type Entry,
  harnessParts,
  loadToolchain,
  type Meta,
  options,
  realAssembly,
  type Toolchain,
} from "./prepared-toolchain.mts";
import { assembleStandIn } from "./stand-in-harness.mjs";

const SELF = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(SELF), "../..");

function standInAssembly(tools: Toolchain, source: string, meta: Meta): Assembly {
  const strict = meta.flags?.includes("onlyStrict") === true;
  if (meta.flags?.includes("raw")) return { source, starts: [], bodyLine: 1 };
  const parts = harnessParts(tools.harness, meta, source);
  return assembleStandIn(source, parts, strict);
}

function origin(line: number | undefined, assembly: Assembly): string {
  if (line === undefined) return "unlocated";
  if (line >= assembly.bodyLine) return "test";
  let name = "prefix";
  for (const [first, part] of assembly.starts) if (line >= first) name = part;
  if (name === "stand-in") return "stand-in";
  // A gap located on the directive line is a module-init gap reported at the unit's start: the body's.
  return name === "directive" ? "test" : `harness:${name}`;
}

/** The refusal's row and the part of the program it falls in. */
function gapRow(tools: Toolchain, result: Awaited<ReturnType<Entry["compile"]>>, assembly: Assembly) {
  const refusal = refusalOf(tools.entry, result);
  return { ...refusal, origin: origin(refusal.line, assembly) };
}

/** The compile the worker runs: a module with fixtures, or one that imports itself, as its whole static graph. */
function compileAsWorker(tools: Toolchain, file: string, body: string, assembled: string, meta: Meta) {
  const graph = discoverFixtureGraph(file, body, { test262Root: join(tools.tree, "test262") });
  const ownGraph =
    Object.keys(graph.fixtureFiles).length > 0 ||
    graph.requiresEntrySelfImportGraph === true ||
    hasPinnedNamespaceSelfModuleImport(graph.entryFile, body);
  const own = options(meta);
  const { importableModules, fileName } = preparedJobOptions({ ...own, ...graph }, ownGraph);
  if (!ownGraph)
    return tools.entry.compile(assembled, { ...own, importableModules, fileName: fileName ?? own.fileName });
  const { fileName: _, ...graphOptions } = own;
  return tools.entry.compileMulti({ ...graph.fixtureFiles, [graph.entryFile]: assembled }, graph.entryFile, {
    ...graphOptions,
    importableModules,
  });
}

async function measureFile(tools: Toolchain, file: string, standIn: boolean): Promise<object> {
  const abs = join(tools.tree, "test262/test", file);
  const source = readFileSync(abs, "utf8");
  const meta = tools.runner.parseMeta(source);
  if (meta.negative) return { file, status: "skip", skipReason: "negative" };
  const assembly = standIn ? standInAssembly(tools, source, meta) : realAssembly(tools, source, meta);
  const flags = { ...(assembly.unmodelled ? { unmodelled: true } : {}) };
  let result: Awaited<ReturnType<Entry["compile"]>>;
  try {
    result = await compileAsWorker(tools, file, source, assembly.source, meta);
  } catch (error) {
    return { file, status: "crash", ...flags, detail: errorText(error) };
  }
  if (!tools.entry.requiredPreparedEmission(result) || !result.success) {
    return { file, status: "compile_error", ...flags, ...gapRow(tools, result, assembly) };
  }
  const details = (tools.entry.requiredPreparedAbortBodies?.(result) ?? []).map((row) => row.detail);
  let instance: WebAssembly.Instance | undefined;
  try {
    instance = tools.runtime.instantiatePreparedArtifact(result).instance;
    (instance.exports.__module_init as (() => void) | undefined)?.();
    if (meta.flags?.includes("async")) return { file, ...asyncRow(instance), ...flags, aborts: details };
    return { file, status: "pass", ...flags, aborts: details };
  } catch (error) {
    const trap = trapOf(tools.entry, result, instance, error);
    return { file, status: "fail", ...flags, detail: errorText(error), ...trap, aborts: details };
  }
}

/** An async file's verdict once its module initializer returned: its drain and the markers on its native stdout. */
function asyncRow(instance: WebAssembly.Instance) {
  const output: string[] = [];
  const drainError = drainAndCaptureNativeStdout(instance.exports, [], (line: string) => output.push(line));
  const marker = (prefix: string) => output.find((line) => line.includes(prefix));
  const failure = marker("Test262:AsyncTestFailure");
  const verdict = asyncRowVerdict({
    failureMarker: failure,
    completed: marker("Test262:AsyncTestComplete") !== undefined,
    drainError,
    prepared: true,
  });
  if (verdict === "pass") return { status: "pass" };
  return { status: "fail", detail: failure ?? (drainError ? errorText(drainError) : `async: ${verdict}`) };
}

const argv = process.argv.slice(2);
if (argv[0] === "--child") {
  const tools = await loadToolchain(argv[1]!);
  await childLoop((file) => measureFile(tools, file, argv[2] === "stand-in"));
} else {
  const value = (flag: string, fallback?: string) => {
    const index = argv.indexOf(flag);
    return index >= 0 ? argv[index + 1] : fallback;
  };
  const harness = value("--harness", "real")!;
  if (harness !== "real" && harness !== "stand-in")
    throw new Error(`--harness must be real or stand-in, got ${harness}`);
  const tree = resolve(value("--tree", REPO_ROOT)!);
  await runPool({
    files: resolve(value("--files")!),
    out: resolve(value("--out")!),
    jobs: Number(value("--jobs", String(availableParallelism()))),
    timeoutMs: Number(value("--timeout-s", "60")) * 1000,
    child: [SELF, "--child", tree, harness],
    cwd: REPO_ROOT,
  });
}
