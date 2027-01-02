// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Compile and run entire CPython test modules on the direct Python frontend.
 * Only an exact match to a completed reference run earns a pass. */
import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.ts";
import { PythonCompileError } from "../packages/frontend-python/src/diagnostics.ts";
import { ORIGINALS } from "../packages/frontend-python/src/staged/standard/library.ts";
import { finderFor } from "../tests/dogfood/python-stdlib-imports.ts";
import { readLibrary, VERSION } from "../tests/dogfood/cpython/snapshot.mjs";
import { compareTests, referenceRows } from "../tests/dogfood/cpython/direct.mjs";

const {
  values: { backend, "include-cpython-only": includeCPythonOnly },
  positionals: [root, report, ...selected],
} = parseArgs({
  allowPositionals: true,
  options: {
    "include-cpython-only": { type: "boolean", default: false },
    backend: { type: "string", default: "wasmgc" },
  },
});
if (!root || !report || !["wasmgc", "linear"].includes(backend))
  throw new Error(
    "Usage: node --import tsx scripts/check-cpython-aot.mjs <Lib> <reference.json> [--backend wasmgc|linear] [--include-cpython-only] [test.test_keyword ...]",
  );
const rows = referenceRows(JSON.parse(readFileSync(report, "utf8")), VERSION, selected);
const raw = readLibrary(root);
const files = new Map();
// Supply read-only UTF-8 data from the same pinned snapshot as the Python sources.
const textFiles = new Map();
for (const [path, data] of raw) {
  if (path.endsWith(".py")) files.set(path, data.toString("latin1"));
  else if (path.endsWith(".txt") && isUtf8(data)) textFiles.set(path, data.toString("utf8"));
}
const find = finderFor(files);
const readDriver = (name) => readFileSync(new URL("../tests/dogfood/cpython/" + name + ".py", import.meta.url), "utf8");
const subject = "import MODULE as subject";
const driver = readDriver("direct").replace(subject, includeCPythonOnly ? readDriver("include-details") : subject);

async function execute(row) {
  const source = find(row.module);
  if (!source?.text) throw new Error("Missing test source for " + row.module);
  const loaded = new Set();
  const resolve = (name) => {
    if (name === "ast" || name === "unicodedata" || ORIGINALS.has(name)) return;
    const file = find(name);
    if (file) loaded.add(file.name);
    return file && raw.has(file.name) ? { ...file, sourceBytes: file.text } : file;
  };
  const main = {
    name: "<unittest>",
    text: driver.replace(subject, "import " + row.module + " as subject"),
  };
  const sourceSHA256 = createHash("sha256").update(raw.get(source.name)).digest("hex");
  try {
    const binary = compileEvaluatedPython(main, resolve, { backend, textFiles });
    for (const file of [
      source.name,
      "unittest/__init__.py",
      "unittest/case.py",
      "unittest/loader.py",
      "unittest/result.py",
      "unittest/suite.py",
    ])
      if (!loaded.has(file)) throw new Error("Direct suite did not load " + file);
    const { output, error } = await runPython(binary);
    if (error !== undefined) return { sourceSHA256, status: "runtime-error", error };
    return { sourceSHA256, ...compareTests(row, output) };
  } catch (error) {
    return {
      sourceSHA256,
      status: error instanceof PythonCompileError ? "refused" : "runner-error",
      error: error.message,
    };
  }
}

for (const row of rows) {
  const result = await execute(row);
  console.log(
    JSON.stringify({
      version: VERSION,
      engine: "direct-python",
      backend,
      ...(includeCPythonOnly ? { includeCPythonOnly } : {}),
      module: row.module,
      referenceTests: row.ran,
      ...result,
    }),
  );
  if (result.status !== "passed") process.exitCode = 1;
}
