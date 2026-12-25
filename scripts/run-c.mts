// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Compile a C file and run it: `pnpm run c <file.c> [-D NAME=value] [--out <file.wasm>] [--native <program>] [--threads <n>]`. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { WASI } from "node:wasi";
import { compileC } from "../src/compiler/c-program.js";
import { THREAD_SHARING } from "../src/ir/passes/share-loops.js";
import { CCompileError } from "../src/frontend/c/diagnostics.js";
import type { FindInclude } from "../src/frontend/c/preprocessor.js";
import { startLoopThreads } from "./loop-threads.mjs";
import { buildExecutable } from "../src/native/build-executable.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    define: { type: "string", short: "D", multiple: true, default: [] },
    out: { type: "string" },
    native: { type: "string" },
    threads: { type: "string" },
  },
});
const [file, ...args] = positionals;
if (!file) {
  console.error(
    "usage: run-c.mts <file.c> [-D NAME=value] [--out <file.wasm>] [--native <program>] [--threads <n>] [-- arguments]",
  );
  process.exit(2);
}
const include: FindInclude = (name, from) => {
  const path = join(dirname(from ?? file), name);
  return existsSync(path) ? { name: path, text: readFileSync(path, "utf8") } : undefined;
};
try {
  const defines = Object.fromEntries(values.define.map((given) => [given.split("=")[0]!, given.split("=")[1] ?? "1"]));
  const threads = Number(values.threads ?? 1);
  const options = { include, defines, ...(threads > 1 && { sharesLoops: THREAD_SHARING }) };
  const binary = compileC({ name: file, text: readFileSync(file, "utf8") }, options);
  if (values.out) writeFileSync(values.out, binary);
  if (values.native) buildExecutable(binary, values.native);
  if (!values.out && !values.native) {
    const wasi = new WASI({ version: "preview1", args: [file, ...args], preopens: { ".": ".", "/": "/" } });
    const { instance } = await startLoopThreads(binary, { wasi_snapshot_preview1: wasi.wasiImport }, threads);
    process.exitCode = wasi.start(instance) as unknown as number;
  }
} catch (error) {
  if (!(error instanceof CCompileError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
