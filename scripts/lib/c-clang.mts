// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Build the original C source with Clang as an explicit alternative to translating js2's IR. */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { linkFlags } from "../../src/native/build-executable.js";
import { findClang, madeFor, NativeBuildError, PROGRAM_SUFFIX, run } from "../../src/native/clang.js";

const flags = (file: string, defines: readonly string[]) => [
  "-O2",
  "-fwrapv",
  "-ffp-contract=off",
  ...defines.map((name) => "-D" + name),
  resolve(file),
];

export function clangNative(file: string, defines: readonly string[], output: string): void {
  const compiler = findClang(process.env.CC?.trim());
  run(compiler, [...flags(file, defines), "-o", resolve(output), ...linkFlags(madeFor(compiler))]);
}

/** A WASI command with its own libc and libm. No host math imports. */
export function clangWasi(file: string, defines: readonly string[]): Uint8Array {
  const sdk = process.env.WASI_SDK_PATH;
  if (!sdk) throw new NativeBuildError("Clang for Wasm needs WASI_SDK_PATH set to a WASI SDK installation");
  const compiler = resolve(sdk, "bin", "clang" + PROGRAM_SUFFIX);
  if (!existsSync(compiler)) throw new NativeBuildError("WASI SDK clang is missing at " + compiler);
  const folder = mkdtempSync(join(tmpdir(), "js2-clang-"));
  try {
    const output = join(folder, "program.wasm");
    run(compiler, ["--target=wasm32-wasip1", ...flags(file, defines), "-lm", "-o", output]);
    return readFileSync(output);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
