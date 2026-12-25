// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What the Prepared standalone path refuses in the files of Node's `lib/` that load with the given public modules (#8802).
 *
 *   node scripts/node-tests/fetch.mjs
 *   npx tsx scripts/node-lib/census.mts --out .tmp/node-lib/census.jsonl [--jobs N] [--timeout-s S] [--compiler DIR] [module ...]
 *
 * Every file is compiled alone, in the function Node wraps it in, and never run: a row holds the blocker of the whole
 * file and those of its parts (`variants.mts`). `--compiler` measures the compiler of another checkout. The report goes
 * to stdout as Markdown.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { childLoop, errorText, readRows, runPool } from "../ir-census/pool.mts";
import { refusalOf } from "../ir-census/prepared-outcome.mts";
import { type Entry, loadToolchain, PREPARED_JS_OPTIONS } from "../ir-census/prepared-toolchain.mts";
import { CHECKOUT, checkoutProblem, PIN } from "../node-tests/fetch.mjs";
import { type Blocker, type CensusRow, renderCensus } from "./census-report.mts";
import { NodeLibrary } from "./lib-source.mts";
import { LIBRARY_PARAMETERS, libraryFiles, wrapLibraryFile } from "../../src/node-library/library-text.ts";
import { TOP_LEVEL, type Variant, variantsOf, WHOLE } from "./variants.mts";

const SELF = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(SELF), "../..");
const MODULES = ["assert", "path", "util", "events", "url", "querystring", "buffer"];

/** Each function the compile left as an abort, or its one refusal. */
async function blockersOf(entry: Entry, { unit, text }: Variant): Promise<Blocker[]> {
  const program = `const compiled = ${wrapLibraryFile(text)};
export function load(${LIBRARY_PARAMETERS}) { return compiled(${LIBRARY_PARAMETERS}); }`;
  try {
    const result = await entry.compileMulti({ "entry.js": program }, "entry.js", PREPARED_JS_OPTIONS);
    if (!entry.requiredPreparedEmission(result) || !result.success)
      return [{ unit, refused: true, detail: refusalOf(entry, result).detail ?? "refused without a detail" }];
    return (entry.requiredPreparedAbortBodies(result) ?? []).map(({ detail }) => ({ unit, refused: false, detail }));
  } catch (error) {
    return [{ unit, refused: true, detail: `compiler crash: ${errorText(error)}` }];
  }
}

async function measure(entry: Entry, library: NodeLibrary, id: string): Promise<CensusRow> {
  const { text, lines } = library.file(id)!;
  const [whole, topLevel, ...units] = variantsOf(text);
  const blockers = await blockersOf(entry, whole!);
  if (blockers.length > 0) blockers.push(...(await blockersOf(entry, topLevel!)));
  // Behind a blocker of the top-level code every other variant only names that one again.
  if (blockers.length > 0 && !blockers.some(({ unit }) => unit === TOP_LEVEL))
    for (const variant of units) blockers.push(...(await blockersOf(entry, variant)));
  return { file: id, lines, units: units.length, blockers };
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: "string" },
      jobs: { type: "string", default: "1" },
      "timeout-s": { type: "string", default: "900" },
      compiler: { type: "string", default: REPO_ROOT },
    },
  });
  if (!values.out) throw new Error("--out is required");
  const problem = checkoutProblem(CHECKOUT, PIN.commit);
  if (problem) throw new Error(`${problem}\nrun: node scripts/node-tests/fetch.mjs`);
  const library = new NodeLibrary(CHECKOUT);
  const modules = positionals.length > 0 ? positionals : MODULES;
  const files = libraryFiles(library, modules).filter(({ standIn }) => !standIn);
  const out = resolve(values.out);
  const list = `${out}.files.txt`;
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(list, files.map(({ id }) => `${id}\n`).join(""));
  await runPool({
    files: list,
    out,
    jobs: Number(values.jobs),
    timeoutMs: Number(values["timeout-s"]) * 1000,
    child: ["--max-old-space-size=3072", SELF, "--child", resolve(values.compiler)],
    cwd: REPO_ROOT,
    recycleAfter: 5,
  });
  console.log(renderCensus(library, modules, readRows<CensusRow>(out)));
}

if (process.argv[2] === "--child") {
  const { entry } = await loadToolchain(process.argv[3]!);
  const library = new NodeLibrary(CHECKOUT);
  await childLoop((id) => measure(entry, library, id));
} else {
  await main();
}
