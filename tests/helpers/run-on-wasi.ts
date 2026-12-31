// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// run-on-wasi.ts <program.mjs> <directory>: compiles the program for `target: "wasi"` and runs it in this process, with
// the directory as its root and a listening socket for the clients of `CLIENTS`. For a program that needs more memory than a test worker has.

import { readFileSync } from "node:fs";
import { WASI } from "node:wasi";
import { compile } from "../../src/index.js";
import { runCommand } from "../../src/threads.js";
import { CLIENTS, withClients } from "./scripted-sockets.js";

const [file, root] = process.argv.slice(2);
const result = await compile(readFileSync(file!, "utf8"), { target: "wasi", ir: true, fileName: "program.js" });
const errors = result.errors.filter(({ severity }) => severity === "error");
if (errors.length > 0) throw new Error(errors.map(({ message }) => message).join("\n"));
const command = { args: ["/program.mjs"], env: { PATH: process.env.PATH! }, preopens: { "/": root! } };
/** Behind the standard streams and the directory. */
const LISTENING = 4;

async function runWithClients(scripts: string): Promise<number> {
  const wasi = new WASI({ version: "preview1", returnOnExit: true, ...command });
  const module = new WebAssembly.Module(result.binary as BufferSource);
  const { wasi_snapshot_preview1: system } = wasi.getImportObject() as any;
  const memory = () => instance.exports.memory as WebAssembly.Memory;
  const { imports, outputs } = withClients(system, memory, LISTENING, JSON.parse(scripts));
  const instance = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: imports });
  const code = wasi.start(instance);
  console.log(JSON.stringify(outputs()));
  return code;
}

const scripts = process.env[CLIENTS];
const selfSpawn = process.env.JS2_TEST_STARTS_ITSELF ? "/bin/js2" : undefined;
process.exitCode = scripts ? await runWithClients(scripts) : runCommand(result.binary, { ...command, selfSpawn });
