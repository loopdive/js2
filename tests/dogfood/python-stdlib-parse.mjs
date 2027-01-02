// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// node --import tsx tests/dogfood/python-stdlib-parse.mjs /path/to/cpython/Lib [wasmgc|linear]
// A syntax census. Importing, compiling and running a module are separate checks.
import { readFileSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import { PythonCompileError } from "../../packages/frontend-python/src/diagnostics.ts";
import { parsePython } from "../../packages/frontend-python/src/parser.ts";

const directory = process.argv[2];
if (!directory) throw new Error("Pass the Lib directory of an unpacked CPython release");
const files = readdirSync(directory, { recursive: true })
  .map((file) => file.split(sep).join("/"))
  .filter(
    (file) => file.endsWith(".py") && !/^(test|idlelib\/idle_test|tkinter\/test|ensurepip\/_bundled)\//.test(file),
  )
  .sort();
if (!files.includes("colorsys.py")) throw new Error("Expected CPython's Lib directory with colorsys.py");

const backend = process.argv[3];
const sources = new Map();
const accepted = [];
const refused = [];
const reasons = new Map();
for (const file of files) {
  try {
    const text = readFileSync(join(directory, file), "utf8");
    if (backend) sources.set(file, text);
    parsePython(text);
    accepted.push(file);
  } catch (error) {
    if (!(error instanceof PythonCompileError)) throw error;
    refused.push({ file, ...error.position, reason: error.detail });
    reasons.set(error.detail, (reasons.get(error.detail) ?? 0) + 1);
  }
}
const summary = {
  files: files.length,
  parsed: accepted.length,
  firstErrors: Object.fromEntries([...reasons].sort((a, b) => b[1] - a[1])),
};
const execution = backend
  ? await (await import("./python-stdlib-run.mjs")).imports(sources, accepted, backend)
  : undefined;
console.log(JSON.stringify({ summary, accepted, refused, execution }, null, 2));
