#!/usr/bin/env -S node --experimental-strip-types
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #1203 — Differential testing harness.
//
// Compares js2wasm output against the V8 reference engine on a corpus of
// JavaScript programs. The premise: test262 measures spec compliance. This
// measures whether real-world programs that compile produce the SAME observable
// output as a reference engine.
//
// Architecture:
//   Lane A (V8 reference): `node <program.js>` via spawnSync, capture stdout
//   Lane B (js2wasm):       compile in-process via `compile()`, run the module
//                           and its Promise jobs, and read the text it printed
//                           from its exports.
//
// Output: `benchmarks/results/diff-test.json` — per-file results.
// Triage:  `scripts/diff-triage.ts` — buckets mismatches by category.
//
// CI gate: `.github/workflows/diff-test.yml` — delta gate (no new mismatches).

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { compile } from "../src/index.ts";
import { printedText } from "../src/shared/contracts/native-output.ts";

const ROOT = resolve(fileURLToPath(import.meta.url), "..", "..");
const CORPUS_DIR = resolve(ROOT, "tests/differential/corpus");

// #1941 — optimize lane. When DIFF_TEST_OPTIMIZE=1, every corpus program is
// compiled with `{ optimize: true }` (Binaryen wasm-opt post-pass) and its
// output is compared against the SAME V8 oracle. This catches wasm-opt
// miscompiles, which no other gate executed before. The lane writes to a
// separate report + baseline so the optimize delta is gated independently.
const OPTIMIZE = process.env.DIFF_TEST_OPTIMIZE === "1";
const OUTPUT_PATH = resolve(
  ROOT,
  OPTIMIZE ? "benchmarks/results/diff-test-optimize.json" : "benchmarks/results/diff-test.json",
);

interface FileResult {
  /** Relative path inside the corpus dir, e.g. "numeric/add.js" */
  file: string;
  /** Top-level category folder, e.g. "numeric" */
  category: string;
  /** stdout from `node <file>` */
  v8_stdout: string;
  /** stdout from compiled .wasm (read from its exports) */
  js2wasm_stdout: string;
  /** Whether outputs match after normalisation */
  match: boolean;
  /** Compile-error or runtime-error message (only set on `error` outcome) */
  error?: string;
  /** Outcome bucket */
  outcome: "match" | "mismatch" | "compile_error" | "runtime_error" | "v8_error" | "malformed_wasm";
  /** Wall-clock millis spent on each lane (for triage) */
  ms_v8: number;
  ms_js2wasm: number;
}

interface Summary {
  /**
   * #5344 — ISO-8601 timestamp of this measurement. Carried INTO the artifact
   * on purpose: every promote job in this repo checks out `fetch-depth: 1`,
   * where `git log -1 -- <path>` returns EMPTY rather than erroring, so a
   * git-derived age silently launders a frozen artifact into "fresh". The
   * committed baseline keeps this field, and both the main-push queue gate
   * (`--last-refresh`) and the delta gate's staleness check read it from there.
   */
  generatedAt: string;
  total: number;
  match: number;
  mismatch: number;
  compile_error: number;
  runtime_error: number;
  v8_error: number;
  /** #2143 — compiler reported success but WebAssembly.validate rejected the binary. */
  malformed_wasm: number;
  /** Mismatches bucketed by top-level category */
  by_category: Record<string, { total: number; match: number; mismatch: number; error: number }>;
  /** Wall-clock seconds */
  duration_s: number;
  /** Per-file results */
  results: FileResult[];
}

// #2787 — strip ANSI SGR escape sequences (e.g. `\x1b[33m…\x1b[39m`) before
// comparing. Node's `console.log` colourises primitives (numbers yellow, etc.)
// when `FORCE_COLOR` is set in the environment — which it is in some dev
// containers (this repo's devcontainer exports `FORCE_COLOR=3`). The js2wasm
// lane buffers plain strings and never colourises, so an un-stripped reference
// spuriously mismatches on virtually every numeric/string program (69 false
// mismatches locally vs 14 real ones in CI, where FORCE_COLOR is unset). The
// reference lane (`runV8`) also forces colour OFF in its env; this strip is
// belt-and-suspenders so the harness is robust regardless of the ambient env.
// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escapes are control characters by definition.
const ANSI_SGR = /\x1b\[[0-9;]*m/g;

/** Normalize stdout for comparison. Strips ANSI colour codes + trailing whitespace per line. */
function normalize(s: string): string {
  return s
    .replace(ANSI_SGR, "")
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""))
    .join("\n")
    .replace(/\n+$/, "");
}

/** Compare two normalized outputs. Currently exact match; future: float tolerance. */
function outputsMatch(a: string, b: string): boolean {
  return normalize(a) === normalize(b);
}

/** Recursively collect `.js` files under `dir`, sorted by relative path. */
function collectCorpusFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  function walk(d: string): void {
    for (const entry of readdirSync(d)) {
      const full = resolve(d, entry);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else if (entry.endsWith(".js")) out.push(full);
    }
  }
  walk(dir);
  return out.sort();
}

/** Run a JS file under Node and return its stdout (lane A — V8 reference). */
function runV8(file: string): { stdout: string; error?: string; ms: number } {
  const t0 = Date.now();
  try {
    const stdout = execFileSync(process.execPath, [file], {
      encoding: "utf-8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "pipe"],
      // #2787 — force colour OFF for the reference lane so `console.log` never
      // emits ANSI SGR codes (the dev container sets FORCE_COLOR=3, which makes
      // Node colourise even when stdout is piped). `FORCE_COLOR=0` overrides the
      // ambient value; `NO_COLOR` is a secondary guard. Without this the
      // reference output is polluted with `\x1b[33m…\x1b[39m` and mismatches the
      // plain js2wasm lane on nearly every numeric/string program.
      env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1" },
    });
    return { stdout, ms: Date.now() - t0 };
  } catch (e: unknown) {
    const ms = Date.now() - t0;
    const err = e as { stderr?: string; message?: string };
    return { stdout: "", error: err.stderr ?? err.message ?? String(e), ms };
  }
}

/**
 * Compile a JS file with js2wasm, run it and read what it printed, also from its
 * Promise jobs (#2787). Exported for tests/issue-2787.test.ts.
 */
export async function runJs2wasm(file: string): Promise<{
  stdout: string;
  error?: string;
  ms: number;
  outcome: "match" | "compile_error" | "runtime_error" | "malformed_wasm";
}> {
  const t0 = Date.now();
  let source: string;
  try {
    source = readFileSync(file, "utf-8");
  } catch (e: unknown) {
    return { stdout: "", error: `read failed: ${(e as Error).message}`, ms: Date.now() - t0, outcome: "runtime_error" };
  }
  // The start is deferred, so that a program that throws still has exports to read its text from.
  const r = await compile(source, { fileName: file, optimize: OPTIMIZE, deferTopLevelInit: true });
  if (!r.success) {
    return {
      stdout: "",
      error: `compile: ${r.errors[0]?.message ?? "unknown"}`,
      ms: Date.now() - t0,
      outcome: "compile_error",
    };
  }
  // #2143 — validate the compiled binary BEFORE instantiating. Previously a
  // malformed binary (compiler reported success but the engine rejects it)
  // surfaced only as a `runtime_error` at instantiate time, indistinguishable
  // from a genuine trap and only when this program happened to be executed.
  // Classify it as a distinct `malformed_wasm` outcome so the gate buckets it
  // as a hard-error-stability signal (#1853) rather than burying it in runtime
  // noise. Both lanes (default + `-O3`) run this — the optimizer already
  // validates its own output (optimize.ts), but the DEFAULT pipeline did not.
  if (!WebAssembly.validate(r.binary)) {
    return {
      stdout: "",
      error: `malformed_wasm: js2wasm reported success but WebAssembly.validate rejected the ${OPTIMIZE ? "-O3" : "default-pipeline"} binary`,
      ms: Date.now() - t0,
      outcome: "malformed_wasm",
    };
  }
  const { instance } = await WebAssembly.instantiate(new Uint8Array(r.binary), {});
  const exports = instance.exports as Record<string, (() => void) | undefined>;
  const stdout = () => printedText(exports).replace(/\n$/, "");
  try {
    exports.__module_init?.();
    exports.__drain_microtasks?.();
  } catch (e: unknown) {
    return {
      stdout: stdout(),
      error: `runtime: ${(e as Error).message ?? String(e)}`,
      ms: Date.now() - t0,
      outcome: "runtime_error",
    };
  }
  return { stdout: stdout(), ms: Date.now() - t0, outcome: "match" };
}

/** Run one file end-to-end and produce a result. */
async function runOne(corpusFile: string): Promise<FileResult> {
  const rel = relative(CORPUS_DIR, corpusFile).replaceAll("\\", "/");
  const category = rel.split("/")[0] ?? "uncategorized";

  const v8 = runV8(corpusFile);
  if (v8.error) {
    return {
      file: rel,
      category,
      v8_stdout: "",
      js2wasm_stdout: "",
      match: false,
      outcome: "v8_error",
      error: v8.error.slice(0, 500),
      ms_v8: v8.ms,
      ms_js2wasm: 0,
    };
  }

  const js = await runJs2wasm(corpusFile);
  if (js.outcome !== "match") {
    return {
      file: rel,
      category,
      v8_stdout: v8.stdout,
      js2wasm_stdout: js.stdout,
      match: false,
      outcome: js.outcome,
      error: js.error?.slice(0, 500),
      ms_v8: v8.ms,
      ms_js2wasm: js.ms,
    };
  }
  const match = outputsMatch(v8.stdout, js.stdout);
  return {
    file: rel,
    category,
    v8_stdout: v8.stdout,
    js2wasm_stdout: js.stdout,
    match,
    outcome: match ? "match" : "mismatch",
    ms_v8: v8.ms,
    ms_js2wasm: js.ms,
  };
}

async function main(): Promise<void> {
  const startMs = Date.now();
  const files = collectCorpusFiles(CORPUS_DIR);
  if (files.length === 0) {
    console.error(`No corpus files found in ${CORPUS_DIR}. Aborting.`);
    process.exit(2);
  }
  console.log(
    `Differential test${OPTIMIZE ? " [optimize lane: -O3]" : ""}: ${files.length} programs in ${relative(ROOT, CORPUS_DIR)}`,
  );

  const results: FileResult[] = [];
  // Serial execution; the harness completes well under the 10-minute budget
  // (~50 ms each in microbench) and parallelism complicates the
  // monkey-patched console.log trick.
  for (let i = 0; i < files.length; i++) {
    const r = await runOne(files[i]!);
    results.push(r);
    const sym = r.outcome === "match" ? "✓" : r.outcome === "mismatch" ? "✗" : "!";
    if (i % 20 === 0 || i === files.length - 1 || r.outcome !== "match") {
      const pct = Math.round(((i + 1) / files.length) * 100);
      const tag = r.outcome === "match" ? "" : `  [${r.outcome}]`;
      console.log(`  ${sym} ${pct.toString().padStart(3)}%  ${r.file}${tag}`);
    }
  }

  const summary: Summary = {
    generatedAt: new Date().toISOString(),
    total: results.length,
    match: 0,
    mismatch: 0,
    compile_error: 0,
    runtime_error: 0,
    v8_error: 0,
    malformed_wasm: 0,
    by_category: {},
    duration_s: 0,
    results,
  };
  for (const r of results) {
    summary[r.outcome]++;
    const c = r.category;
    summary.by_category[c] ??= { total: 0, match: 0, mismatch: 0, error: 0 };
    summary.by_category[c].total++;
    if (r.outcome === "match") summary.by_category[c].match++;
    else if (r.outcome === "mismatch") summary.by_category[c].mismatch++;
    else summary.by_category[c].error++;
  }
  summary.duration_s = (Date.now() - startMs) / 1000;

  mkdirSync(dirname(OUTPUT_PATH), { recursive: true });
  writeFileSync(OUTPUT_PATH, JSON.stringify(summary, null, 2));

  // Console summary
  const matchPct = ((summary.match / summary.total) * 100).toFixed(1);
  console.log("");
  console.log(`Differential test: ${summary.total} programs (${summary.duration_s.toFixed(1)}s)`);
  console.log(`  Match:           ${summary.match.toString().padStart(4)}  (${matchPct}%)`);
  console.log(`  Mismatch:        ${summary.mismatch.toString().padStart(4)}`);
  console.log(`  Compile error:   ${summary.compile_error.toString().padStart(4)}`);
  console.log(`  Runtime error:   ${summary.runtime_error.toString().padStart(4)}`);
  console.log(`  Malformed wasm:  ${summary.malformed_wasm.toString().padStart(4)}`);
  console.log(`  V8 error:        ${summary.v8_error.toString().padStart(4)}`);
  console.log("");
  console.log("By category:");
  for (const [c, s] of Object.entries(summary.by_category).sort()) {
    const pct = ((s.match / s.total) * 100).toFixed(0);
    console.log(`  ${c.padEnd(12)}  ${s.match.toString().padStart(3)}/${s.total.toString().padEnd(3)} match (${pct}%)`);
  }
  console.log("");
  console.log(`Wrote ${relative(ROOT, OUTPUT_PATH)}`);

  // Exit non-zero if any non-match outcome — useful for local dev.
  // CI uses the dedicated delta-gate workflow which compares against the baseline.
  process.exit(summary.match === summary.total ? 0 : 1);
}

// Only run the full corpus when invoked as a script (not when imported by the
// scoped regression test, which imports `runJs2wasm` directly).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error("Fatal:", e);
    process.exit(2);
  });
}
