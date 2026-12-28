// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// node --import tsx tests/dogfood/python-quopri.mjs /path/to/Python-3.13.18/Lib
// Exercise the four pure byte helpers. The whole module also imports binascii and sys.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { compileEvaluatedPython, runPython } from "../../src/compiler/python-program.ts";

const directory = process.argv[2];
if (!directory) throw new Error("Pass the Lib directory of unpacked CPython 3.13.18");
const source = readFileSync(join(directory, "quopri.py"), "utf8");
function section(start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first);
  assert(first >= 0 && last > first, "Expected CPython 3.13.18 quopri.py");
  return source.slice(first, last);
}
const helpers =
  section("ESCAPE =", "try:") + section("def needsquoting(", "def encode(") + section("def ishex(", "def main(");
// Supply each input as a literal so the evaluator knows it during translation.
const probe = Array.from(
  { length: 256 },
  (_, i) =>
    'b = b"\\x' +
    i.toString(16).padStart(2, "0") +
    '"\n' +
    "print(needsquoting(b, True, True), needsquoting(b, False, False), quote(b), ishex(b), unhex(quote(b)[1:]))\n",
).join("");
const program = compileEvaluatedPython({ name: "main.py", text: helpers + probe }, () => undefined);
const { output, error } = await runPython(program);
assert.equal(error, undefined);
// Only the compiler reads the supplied source. The oracle uses the host's own stdlib.
const expected = execFileSync("python3", ["-I", "-"], {
  input: "from quopri import needsquoting, quote, ishex, unhex\n" + probe,
  encoding: "utf8",
});
assert.equal(output, expected);
console.log("quopri helpers match CPython for all 256 byte values");
