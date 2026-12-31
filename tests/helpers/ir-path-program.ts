// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { CompileOptions } from "../../src/index.js";

/**
 * What the TypeScript program `source`, compiled with `options`, prints on the default path, without empty lines, and the compiler's errors. It
 * runs in a process of its own: a test worker has not the memory for a program with Node's library. The compiler runs as
 * a user has it, without its self-checks (`JS2WASM_VALIDATE_PREPARED`): some of these programs have more nodes than the
 * `Set` of a check can hold.
 */
export async function runOnIrPath(
  source: string,
  options: CompileOptions = {},
): Promise<{ printed: string; errors: unknown[] }> {
  const script = fileURLToPath(new URL("run-on-ir-path.ts", import.meta.url));
  const flags = ["--max-old-space-size=4500", "--import", "tsx", script, source, JSON.stringify(options)];
  const { stdout } = await promisify(execFile)(process.execPath, flags, {
    env: { ...process.env, JS2WASM_VALIDATE_PREPARED: "0" },
  });
  // Before the report come the lines that a program with timers shows on its own.
  return JSON.parse(stdout.trimEnd().split("\n").at(-1)!) as { printed: string; errors: unknown[] };
}
