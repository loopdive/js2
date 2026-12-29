// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** WASI commands that start others on threads (#10123), built quickly and run in Node, and scripts of Node beside them. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import type { CompileOptions, CompileResult } from "../../src/index.js";
import type { CommandSurroundings } from "../../src/threads.js";
import { unoptimizedNativeProgram } from "../native-helpers.js";
import { compileApart } from "./child-compile.js";

export async function commands(source: string, options: CompileOptions): Promise<CompileResult> {
  const own = {
    fileName: "program.cjs",
    allowJs: true,
    environment: "wasi",
    prefer: "quick-build",
    ...options,
  } as const;
  const result = await compileApart(source, own);
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  return result;
}

/** What `program` prints: the text of a script for Node, or a WASI command. */
export function printed(program: string | Uint8Array, command: CommandSurroundings = {}): string {
  const folder = mkdtempSync(join(tmpdir(), "js2-worker-test-"));
  try {
    const file = join(folder, typeof program === "string" ? "program.cjs" : "program.wasm");
    writeFileSync(file, program);
    // In a process of its own: a command writes to the output itself.
    const run = `import { runCommand } from ${JSON.stringify(new URL("../../src/threads.ts", import.meta.url).href)};
      import { readFileSync } from "node:fs";
      process.exitCode = runCommand(readFileSync(${JSON.stringify(file)}), ${JSON.stringify(command)});`;
    const args = typeof program === "string" ? [file] : ["--import", "tsx", "--input-type=module", "--eval", run];
    const { stdout, stderr, status } = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 60_000 });
    if (status !== 0) throw new Error(`exit code ${status}: ${stderr}`);
    return stdout;
  } finally {
    rmSync(folder, { recursive: true });
  }
}

/** What the command `binary`, which keeps its objects in linear memory, prints as a program for this machine. */
export function printedNatively(binary: Uint8Array): string {
  const program = unoptimizedNativeProgram(binary);
  try {
    const { stdout, stderr, status } = program.run();
    expect([stderr, status]).toEqual(["", 0]);
    return String(stdout);
  } finally {
    program.remove();
  }
}
