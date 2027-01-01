// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Compile a C file and run it: `pnpm run c [--compiler js2|clang] <file.c> [-D NAME=value] [--out <file.wasm>] [--native <program>]`. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { WASI } from "node:wasi";
import { compileC } from "../src/compiler/c-program.js";
import { CCompileError } from "../packages/frontend-c/src/diagnostics.js";
import type { FindInclude } from "../packages/frontend-c/src/preprocessor.js";
import { buildExecutable } from "../src/native/build-executable.js";
import { NativeBuildError } from "../src/native/clang.js";
import { clangNative, clangWasi } from "./lib/c-clang.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    compiler: { type: "string", default: "js2" },
    define: { type: "string", short: "D", multiple: true, default: [] },
    out: { type: "string" },
    native: { type: "string" },
  },
});
const [file, ...args] = positionals;
if (!file || !["js2", "clang"].includes(values.compiler)) {
  console.error(
    "usage: run-c.mts [--compiler js2|clang] <file.c> [-D NAME=value] [--out <file.wasm>] [--native <program>] [-- arguments]",
  );
  process.exit(2);
}
function withJs2(file: string): Uint8Array {
  const include: FindInclude = (name, from) => {
    const path = join(dirname(from ?? file), name);
    return existsSync(path) ? { name: path, text: readFileSync(path, "utf8") } : undefined;
  };
  const defines = Object.fromEntries(
    values.define.map((given) => {
      const separator = given.indexOf("=");
      return separator < 0 ? [given, "1"] : [given.slice(0, separator), given.slice(separator + 1)];
    }),
  );
  return compileC({ name: file, text: readFileSync(file, "utf8") }, { include, defines });
}

async function runWasi(file: string, binary: Uint8Array) {
  const wasi = new WASI({ version: "preview1", args: [file, ...args], preopens: { ".": ".", "/": "/" } });
  const { instance } = await WebAssembly.instantiate(binary as BufferSource, {
    wasi_snapshot_preview1: wasi.wasiImport,
  });
  process.exitCode = wasi.start(instance) as unknown as number;
}

try {
  const clang = values.compiler === "clang";
  if (clang && values.native) clangNative(file, values.define, values.native);
  if (!clang || values.out || !values.native) {
    const binary = clang ? clangWasi(file, values.define) : withJs2(file);
    if (!clang && values.native) buildExecutable(binary, values.native);
    if (values.out) writeFileSync(values.out, binary);
    else if (!values.native) await runWasi(file, binary);
  }
} catch (error) {
  if (!(error instanceof CCompileError || error instanceof NativeBuildError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
