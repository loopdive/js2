// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Compiles large programs outside the test worker, which has less memory and does not answer vitest meanwhile. */
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { deserialize } from "node:v8";
import type { nodeCommands } from "../../scripts/node-tests/wasi-command.mts";
import type { AgentCommands } from "./compile-with-agents.js";
import type { CompileOptions, CompileResult } from "../../src/index.js";

/** What the program `helper` of this folder writes for `input` on its stdin. */
function outputOf(helper: string, input: string, ...args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, JS2WASM_VALIDATE_PREPARED: "0" };
    const file = fileURLToPath(new URL(helper, import.meta.url));
    const command = ["--max-old-space-size=4096", "--import", "tsx", file, ...args];
    const options = { env, encoding: "buffer", maxBuffer: 2 ** 28 } as const;
    const child = execFile(process.execPath, command, options, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    );
    child.stdin!.end(input);
  });
}

/** (#9351) What `answer()` of the compiled program says once its `start()` is through (`web-program.mjs`). */
export const answerOf = async (source: string, platform?: "node"): Promise<string> =>
  `${await outputOf("./web-program.mjs", source, ...(platform ? [platform] : []))}`;

/** (#9387) The result of `compile`, without `importObject`, whose functions cannot leave a process. */
export const compileApart = async (source: string, options: CompileOptions): Promise<CompileResult> =>
  deserialize(await outputOf("./compile-apart.mjs", source, JSON.stringify(options)));

/** Compile an on-disk project with CommonJS resolution outside the Vitest worker. */
export const compileProjectApart = async (entry: string, options: CompileOptions): Promise<CompileResult> =>
  deserialize(await outputOf("./compile-apart.mjs", "", JSON.stringify(options), entry, "--project"));

/** Link both command images and any registered children in a single compiler process. */
export const nodeCommandsApart = async (...options: Parameters<typeof nodeCommands>): ReturnType<typeof nodeCommands> =>
  deserialize(await outputOf("./compile-apart.mjs", JSON.stringify(options), "{}", "", "--commands"));

/** (#10124) A script with the agents of test262 as commands for WasmGC and linear memory. */
export const compileWithAgentsApart = async (source: string): Promise<AgentCommands> =>
  deserialize(await outputOf("./compile-with-agents.ts", source));

/** (#10188) {@link compileApart} of several files, by their name (`compileMulti`). */
export const compileFilesApart = async (
  files: Readonly<Record<string, string>>,
  entry: string,
  options: CompileOptions,
): Promise<CompileResult> =>
  deserialize(await outputOf("./compile-apart.mjs", JSON.stringify(files), JSON.stringify(options), entry));
