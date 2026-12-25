// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { CLIENTS, type ClientStep } from "./scripted-sockets.js";

const run = promisify(execFile);

interface Finished {
  readonly lines: string[];
  /** The directory it ran in, empty before. */
  readonly root: string;
}

/**
 * Runs the ES module `source` as a WASI command of js2 and in Node, each in a directory of its own. The command is compiled in
 * a process of its own, for the reasons that `ir-path-program.ts` names. `clients` come to its first server; its last line is
 * then what they got.
 */
export async function runOnWasiAndNode(
  source: string,
  clients?: readonly ClientStep[][],
): Promise<{ readonly wasi: Finished; readonly node: Finished }> {
  const folder = mkdtempSync(join(tmpdir(), "js2-wasi-and-node-"));
  const file = join(folder, "program.mjs");
  writeFileSync(file, source);
  const [wasiRoot, nodeRoot] = ["wasi-", "node-"].map((name) => mkdtempSync(join(folder, name))) as [string, string];
  const script = fileURLToPath(new URL("run-on-wasi.ts", import.meta.url));
  const preload = clients ? ["--no-warnings", "--import", new URL("real-clients.ts", import.meta.url).href] : [];
  const flags = ["--no-warnings", "--stack-size=8000", "--max-old-space-size=4500", "--import", "tsx"];
  const env = { ...process.env, JS2WASM_VALIDATE_PREPARED: "0", [CLIENTS]: clients && JSON.stringify(clients) };
  const [wasi, node] = await Promise.all([
    run(process.execPath, [...flags, script, file, wasiRoot], { env }),
    run(process.execPath, [...preload, file], { cwd: nodeRoot, env }),
  ]);
  return {
    wasi: { lines: wasi.stdout.split("\n"), root: wasiRoot },
    node: { lines: node.stdout.split("\n"), root: nodeRoot },
  };
}
