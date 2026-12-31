// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Writes what the page /python/ (#10567) shows of CPython's own test suite, from the reports of scripts/check-cpython.mjs for
 * WebAssembly. The suite may come in parts, which can run side by side.
 *
 *   node scripts/cpython-results.mjs [--commit <sha>] [--cases <cases.txt>] <report.jsonl>...
 *
 * A module that is skipped doesn't say how many cases it has. cpython-case-counts.json has the numbers of regular Python.
 * For another version, `--cases` writes them anew from the names of all cases, one in a line, as a build of that version on
 * Linux lists them: `./python -m test -u all --list-cases`.
 *
 * In website/public/benchmarks/results/, cpython-tests.json has the newest results and cpython-history.json the pass rate
 * over time. With `--commit` the reports are from that earlier commit and only the history changes.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

const RESULTS = join(import.meta.dirname, "../website/public/benchmarks/results");
const HISTORY = join(RESULTS, "cpython-history.json");
const COUNTS = join(import.meta.dirname, "cpython-case-counts.json");
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const write = (file, content) => writeFileSync(file, `${JSON.stringify(content, null, 1)}\n`);
const sum = (values) => values.reduce((total, value) => total + value, 0);

const {
  values: { commit: earlier, cases: casesFile },
  positionals: reportFiles,
} = parseArgs({ allowPositionals: true, options: { commit: { type: "string" }, cases: { type: "string" } } });
const reports = reportFiles.map((file) => JSON.parse(readFileSync(file, "utf8")));
const [{ version, available, timeout }] = reports;
if (reports.some((report) => report.target !== "wasm" || report.version !== version))
  throw new Error("Expected reports of one version for WebAssembly");

const rows = reports.flatMap((report) => report.rows).sort((a, b) => (a.module < b.module ? -1 : 1));
if (rows.length !== available || new Set(rows.map(({ module }) => module)).size !== available)
  throw new Error(`Expected each of the ${available} test modules once, received ${rows.length}`);

const names = new Set(rows.map(({ module }) => module));
/** The module of a case. A package such as test_capi is one module of the suite. */
function moduleOf(name) {
  let module = name;
  while (module && !names.has(module)) module = module.slice(0, Math.max(module.lastIndexOf("."), 0));
  return module;
}
if (casesFile) {
  const listed = Object.groupBy(readFileSync(casesFile, "utf8").trim().split("\n"), moduleOf);
  const counts = [...names].map((name) => [name, listed[name]?.length ?? 0]);
  write(COUNTS, { version, modules: Object.fromEntries(counts) });
}
const listed = JSON.parse(readFileSync(COUNTS, "utf8"));
if (listed.version !== version)
  throw new Error(`cpython-case-counts.json is for CPython ${listed.version}, use --cases`);

const modules = rows.map(({ module, status, discovered = 0, passed = [], skip, error }) => ({
  name: module.replace(/^test\./, ""),
  status,
  total: Math.max(discovered, listed.modules[module]),
  passed: passed.length,
  ...(skip && { reason: skip }),
  ...(error && { reason: error.trim().split("\n").at(-1).slice(0, 200) }),
}));
const cases = Object.fromEntries(
  Object.keys(reports[0].counts).map((name) => [name, sum(reports.map(({ counts }) => counts[name]))]),
);
cases.total = sum(modules.map(({ total }) => total));
const commit = git("rev-parse", "--short=9", earlier ?? git("merge-base", "HEAD", "origin/main"));
if (!earlier) {
  const date = new Date().toISOString().slice(0, 10);
  write(join(RESULTS, "cpython-tests.json"), { version, date, commit, timeoutSeconds: timeout / 1000, cases, modules });
}

const timestamp = new Date(git("show", "-s", "--format=%cI", commit)).toISOString();
const others = JSON.parse(readFileSync(HISTORY, "utf8")).filter((run) => run.commit !== commit);
const history = [...others, { commit, timestamp, passed: cases.passed, total: cases.total }];
write(
  HISTORY,
  history.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)),
);
console.log(commit, cases);
