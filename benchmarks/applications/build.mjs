import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolvedProgram } from "../../scripts/lib/resolved-program.mjs";
import { compilePreparedBenchmark } from "../../src/benchmarks/prepared-compile.ts";

const [dir, name, target] = process.argv.slice(2);
const exports = [
  { name: "run", arity: 1 },
  { name: "size", arity: 0 },
  { name: "at", arity: 1 },
];
if (name === "acorn") exports.push({ name: "append", arity: 1 }, { name: "ready", arity: 0 });
const program = await resolvedProgram(dir, join(dir, name + ".mjs"), exports);
const result = await compilePreparedBenchmark(program, { target, unsupportedCode: "throw" });
const path = join(dir, name + "-" + target);
if (result.ok) writeFileSync(path + ".wasm", result.binary);
writeFileSync(
  path + ".json",
  JSON.stringify(
    result.ok
      ? { compileMs: result.compileMs, bytes: result.binary.length }
      : { error: result.error, stage: result.stage },
  ),
);
