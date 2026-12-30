// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Writes what the page /python/ (#10567) shows of CPython's own test suite, website/public/benchmarks/results/cpython-tests.json,
 * from the reports of scripts/check-cpython.mjs for WebAssembly. The suite may come in parts, which can run side by side.
 *
 *   node scripts/cpython-results.mjs <cases.txt> <report.jsonl>...
 *
 * `cases.txt` names the cases of the whole suite, one in a line, as regular Python lists them: a module that is skipped
 * doesn't say how many it has. It comes from a build of the same version on Linux: `./python -m test -u all --list-cases`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const RESULTS = join(import.meta.dirname, "../website/public/benchmarks/results/cpython-tests.json");
const sum = (values) => values.reduce((total, value) => total + value, 0);

const [casesFile, ...reportFiles] = process.argv.slice(2);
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
const listed = Map.groupBy(readFileSync(casesFile, "utf8").trim().split("\n"), moduleOf);

const modules = rows.map(({ module, status, discovered = 0, passed = [], skip, error }) => ({
  name: module.replace(/^test\./, ""),
  status,
  total: Math.max(discovered, listed.get(module)?.length ?? 0),
  passed: passed.length,
  ...(skip && { reason: skip }),
  ...(error && { reason: error.trim().split("\n").at(-1).slice(0, 200) }),
}));
const cases = Object.fromEntries(
  Object.keys(reports[0].counts).map((name) => [name, sum(reports.map(({ counts }) => counts[name]))]),
);
cases.total = sum(modules.map(({ total }) => total));
const commit = execFileSync("git", ["merge-base", "HEAD", "origin/main"], { encoding: "utf8" }).trim().slice(0, 9);
const date = new Date().toISOString().slice(0, 10);
const content = { version, date, commit, timeoutSeconds: timeout / 1000, cases, modules };
writeFileSync(RESULTS, `${JSON.stringify(content, null, 1)}\n`);
console.log(cases);
