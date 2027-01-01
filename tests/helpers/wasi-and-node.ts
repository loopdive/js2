// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { text } from "node:stream/consumers";
import { CLIENTS, type ClientStep } from "./scripted-sockets.js";

interface Given {
  /** They come to the first server of the program; its last line is then what they got. */
  readonly clients?: readonly ClientStep[][];
  /** What the program reads of its standard input. */
  readonly input?: string;
  /** Whether it may start itself as a child process. */
  readonly startsItself?: boolean;
  /** Whether `source` is a CommonJS file. */
  readonly isCommonJs?: boolean;
}

interface Finished {
  readonly lines: string[];
  readonly errors: string;
  readonly code: number;
  /** The directory it ran in, empty before. */
  readonly root: string;
}

/**
 * Runs the module `source` as a WASI command of js2 and in Node, each in a directory of its own. The command is compiled in
 * a process of its own, for the reasons that `ir-path-program.ts` names.
 */
export async function runOnWasiAndNode(
  source: string,
  { clients, input = "", startsItself, isCommonJs }: Given = {},
): Promise<{ readonly wasi: Finished; readonly node: Finished }> {
  const folder = mkdtempSync(join(tmpdir(), "js2-wasi-and-node-"));
  const file = join(folder, isCommonJs ? "program.cjs" : "program.mjs");
  writeFileSync(file, source);
  const [wasiRoot, nodeRoot] = ["wasi-", "node-"].map((name) => mkdtempSync(join(folder, name))) as [string, string];
  const script = fileURLToPath(new URL("run-on-wasi.ts", import.meta.url));
  const preload = clients ? ["--no-warnings", "--import", new URL("real-clients.ts", import.meta.url).href] : [];
  const flags = ["--no-warnings", "--stack-size=8000", "--max-old-space-size=4500", "--import", "tsx"];
  const env = {
    ...process.env,
    JS2WASM_VALIDATE_PREPARED: "0",
    [CLIENTS]: clients && JSON.stringify(clients),
    JS2_TEST_STARTS_ITSELF: startsItself ? "1" : undefined,
  };
  const run = async (options: string[], root: string): Promise<Finished> => {
    const child = spawn(process.execPath, options, { env, cwd: options.includes(script) ? undefined : root });
    child.stdin.end(input);
    const [output, errors, [code]] = await Promise.all([text(child.stdout), text(child.stderr), once(child, "close")]);
    return { lines: output.split("\n"), errors, code, root };
  };
  const [wasi, node] = await Promise.all([
    run([...flags, script, file, wasiRoot], wasiRoot),
    run([...preload, file], nodeRoot),
  ]);
  if (wasi.code !== node.code)
    throw new Error(`ended with ${wasi.code}, in Node with ${node.code}\n${wasi.errors}\n${node.errors}`);
  return { wasi, node };
}
