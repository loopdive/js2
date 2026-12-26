// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Runs a program that the IR path compiled for `target: "wasi"` under node's WASI. */
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { WASI, type WASIOptions } from "node:wasi";
import { expect } from "vitest";
import { type CompileOptions, compile } from "../../src/index.js";

type Exports = Record<string, Function>;

interface CommandHost extends Pick<WASIOptions, "args" | "env" | "preopens"> {
  readonly stdin?: string | Uint8Array;
  readonly compile?: CompileOptions;
  /** What the host has beside WASI. */
  readonly imports?: WebAssembly.Imports;
  /** Has the exports in place of the start. */
  readonly use?: (exports: Exports) => void;
}

/** What the command writes on each stream, and its exit status. */
export async function runWasiCommand(source: string, { compile: how, ...host }: CommandHost = {}) {
  // The compiler never waits, and a worker that never does either cannot report to vitest.
  await setImmediate();
  const result = await compile(source, { target: "wasi", ir: true, ...how });
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  return runWasiModule(result.binary, host);
}

/** {@link runWasiCommand} of a compiled command. */
export async function runWasiModule(
  binary: Uint8Array,
  { stdin = "", use, imports, ...options }: Omit<CommandHost, "compile"> = {},
) {
  const folder = mkdtempSync(join(tmpdir(), "js2-wasi-"));
  try {
    const [input, ...outputs] = ["in", "out", "err"].map((name) => join(folder, name));
    writeFileSync(input!, stdin);
    const open = [openSync(input!, "r"), ...outputs.map((file) => openSync(file, "w"))];
    const [descriptor, stdout, stderr] = open;
    const wasi = new WASI({ version: "preview1", returnOnExit: true, stdin: descriptor, stdout, stderr, ...options });
    const instance = await WebAssembly.instantiate(new WebAssembly.Module(binary as BufferSource), {
      ...(wasi.getImportObject() as WebAssembly.Imports),
      ...imports,
    });
    if (use) wasi.finalizeBindings(instance);
    const status = use ? use(instance.exports as Exports) : wasi.start(instance);
    open.forEach((file) => closeSync(file));
    const [out, err] = outputs.map((file) => readFileSync(file, "utf8"));
    return { out, err, status };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
