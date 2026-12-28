// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// node --import tsx tests/dogfood/python-quopri.mjs /path/to/Python-3.13.18/Lib
// Import the complete original module and exercise its four pure byte helpers.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { finderFor, tryImport } from "./python-stdlib-imports.ts";

const directory = process.argv[2];
if (!directory) throw new Error("Pass the Lib directory of unpacked CPython 3.13.18");
const source = readFileSync(join(directory, "quopri.py"), "utf8");
// Supply each input as a literal so the evaluator knows it during translation.
const probe = Array.from(
  { length: 256 },
  (_, i) =>
    'b = b"\\x' +
    i.toString(16).padStart(2, "0") +
    '"\n' +
    "print(needsquoting(b, True, True), needsquoting(b, False, False), quote(b), ishex(b), unhex(quote(b)[1:]))\n",
).join("");
// Only the compiler reads the supplied source. The oracle uses the host's own stdlib.
const code = "from quopri import needsquoting, quote, ishex, unhex\n" + probe;
const expected = execFileSync("python3", ["-I", "-"], {
  input: code,
  encoding: "utf8",
});
const find = finderFor(new Map([["quopri.py", source]]));
for (const backend of ["wasmgc", "linear"]) {
  const result = await tryImport("quopri.py", source, find, backend, { code, expected });
  assert.equal(result.source, "supplied", result.error);
  assert.equal(result.matched, true, result.error ?? result.actual);
  console.log(backend, "quopri helpers match CPython for all 256 byte values");
}
