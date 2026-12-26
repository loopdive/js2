// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// run-on-wasi.ts <program.mjs> <directory>: compiles the program for `target: "wasi"` and runs it in this process, with
// the directory as its root and a listening socket for the clients of `CLIENTS`. For a program that needs more memory than a test worker has.

import { readFileSync } from "node:fs";
import { WASI } from "node:wasi";
import { compile } from "../../src/index.js";
import { CLIENTS, withClients } from "./scripted-sockets.js";

const [file, root] = process.argv.slice(2);
const result = await compile(readFileSync(file!, "utf8"), { target: "wasi", ir: true, fileName: "program.js" });
const errors = result.errors.filter(({ severity }) => severity === "error");
if (errors.length > 0) throw new Error(errors.map(({ message }) => message).join("\n"));
const env = { PATH: process.env.PATH };
const wasi = new WASI({ version: "preview1", returnOnExit: true, args: ["program"], env, preopens: { "/": root! } });
const module = new WebAssembly.Module(result.binary as BufferSource);
/** Behind the standard streams and the directory. */
const LISTENING = 4;
const scripts = process.env[CLIENTS];
const { wasi_snapshot_preview1: system } = wasi.getImportObject() as any;
const { imports, outputs } = scripts
  ? withClients(system, () => instance.exports.memory as WebAssembly.Memory, LISTENING, JSON.parse(scripts))
  : { imports: system };
const instance = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: imports });
process.exitCode = wasi.start(instance);
if (outputs) console.log(JSON.stringify(outputs()));
